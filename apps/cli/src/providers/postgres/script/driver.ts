import { randomUUID } from "node:crypto";
import type Client from "pg/lib/client.js";
import type { Result } from "pg/lib/query.js";
import { type Json, RunnelError } from "../../../protocol.ts";
import { isRawJson, negativeZero } from "../../../shared/json.ts";
import type { StartScript } from "../../provider.ts";
import { encoded, snapshot } from "../../result.ts";
import { connect } from "../client.ts";
import { makePool } from "../pool.ts";
import { BACKEND } from "../schema.ts";
import { writeSession } from "../session.ts";
import { type Config, readUri } from "../uri.ts";
import { outcome, scriptError } from "./errors.ts";
import { convert, type Input, knownTypes, readInput, send } from "./statement.ts";

type Run = Parameters<StartScript>[0];
type State = {
  id: string;
  /** The database is working for the client. It undoes an open transaction by itself. */
  busy: boolean;
  /** The database no longer knows the client by its name. */
  renamed: boolean;
};

/** Values a script's result can hold besides JSON's own, in the same text as `query` has. */
function scalar(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value))
    return Object.is(value, -0) ? negativeZero : value;
  if (typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array) return `\\x${Buffer.from(value).toString("hex")}`;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  // A number that no JavaScript number holds, from a JSON column.
  if (isRawJson(value)) return value;
}

/** What a script sees of a result. */
const shown = ({ command, rowCount, rows, fields }: Result) => ({
  command,
  rowCount,
  rows,
  fields: fields.map((field) => ({ ...field })),
});

/**
 * One database for a script, with the two calls of a `pg` pool. It is made of closures only, so
 * nothing in it leads to the driver.
 */
function handle(
  config: Config,
  db: string,
  application: string,
  session: (id: string, ended?: boolean) => void,
  { active, signal }: Run
) {
  const types = knownTypes();
  const states = new Map<Client, State>();
  const pool = makePool(async (signal) => {
    const client = await connect(config, db, signal, application);
    const values = [String(client.processID)];
    const [found] = await send(client, { text: BACKEND, values, rowMode: "array" }, types).catch(
      () => []
    );
    active();
    const backend = String(found?.rows[0]?.[0] ?? "");
    const state = { id: writeSession({ db, application, backend }), busy: false, renamed: false };
    client.connection.on("parameterStatus", ({ parameterName, parameterValue }) => {
      if (parameterName === "application_name")
        state.renamed = !String(parameterValue).startsWith(application);
    });
    client.once("end", () => states.delete(client));
    states.set(client, state);
    session(state.id);
    return client;
  });
  signal.addEventListener("abort", () => {
    for (const { id, busy } of states.values()) if (!busy) session(id, true);
  });

  async function run(client: Client, input: Input) {
    active();
    const state = states.get(client);
    if (!state) throw new RunnelError("DatabaseUnavailable");
    state.busy = true;
    try {
      if (state.renamed && client.getTransactionStatus() !== "E") {
        await send(client, { text: `set application_name = '${application}'`, values: [] }, types);
        active();
      }
      const results = await send(client, input, types);
      active();
      await convert(client, results, types);
      const [first, ...others] = results.map(shown);
      return others.length ? [first, ...others] : first;
    } finally {
      state.busy = false;
    }
  }
  /** Every error passes here, so that none of the driver's reaches the script. */
  function guard<A>(work: () => Promise<A>, sql = ""): Promise<A> {
    const { promise, resolve, reject } = Promise.withResolvers<A>();
    work().then(resolve, (error) => {
      try {
        active();
        reject(scriptError(error, sql, config));
      } catch (ended) {
        // A script may end without waiting for everything, and nobody is left to catch this.
        promise.catch(() => {});
        reject(ended);
      }
    });
    return promise;
  }
  function query(run: (input: Input) => Promise<unknown>) {
    return (text: unknown, values?: unknown) => {
      let input: Input;
      try {
        input = readInput(text, values);
      } catch (error) {
        return Promise.reject(error);
      }
      return guard(() => run(input), input.text);
    };
  }

  return Object.freeze({
    query: query(async (input) => {
      active();
      return pool.use(signal, true, async (client) => {
        const result = await run(client, input);
        if (client.getTransactionStatus() === "I") return result;
        throw new RunnelError(
          "QueryInvalid",
          "db.query can't leave a transaction open. It was rolled back. Use one client from db.connect() for all of it."
        );
      });
    }),
    connect: () =>
      guard(async () => {
        active();
        const lent = Promise.withResolvers<Client>();
        const returned = Promise.withResolvers<void>();
        pool
          .use(signal, true, (client) => {
            lent.resolve(client);
            return returned.promise;
          })
          .catch(lent.reject);
        const client = await lent.promise;
        let last: Promise<unknown> = Promise.resolve();
        let released = false;
        const check = () => {
          if (released)
            throw new RunnelError(
              "InputInvalid",
              "This client was released. Get another one from db.connect()."
            );
        };
        return Object.freeze({
          query: query(async (input) => {
            check();
            const result = last.then(() => run(client, input));
            last = result.catch(() => {});
            return result;
          }),
          release(destroy?: unknown) {
            check();
            released = true;
            void last.then(() => {
              if (destroy) client.connection.stream.destroy();
              returned.resolve();
            });
          },
        });
      }),
  });
}

export const startScript: StartScript = (run) => ({
  encode: (value) => encoded(() => snapshot(value ?? null, scalar) as Json),
  failure: outcome,
  open(uri, session) {
    const config = readUri(uri);
    // The server finds what a killed script left running by this name.
    const application = `runnel-${randomUUID()}`;
    const handles = new Map<string, ReturnType<typeof handle>>();
    return (db) => {
      const found = handles.get(db) ?? handle(config, db, application, session, run);
      handles.set(db, found);
      return found;
    };
  },
});
