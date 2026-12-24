import { EventEmitter, once } from "node:events";
import { createServer, type Socket } from "node:net";
import type { TestContext } from "node:test";
import { TLSSocket } from "node:tls";
import { DATABASES, END_SESSIONS, TABLE, TABLES } from "../src/providers/postgres/schema.ts";
import { type Step, TYPE_STEPS } from "../src/providers/postgres/values.ts";

type Failure = { code: string; message: string; [field: string]: string };
export type Answer = {
  columns?: { name: string; type: number }[];
  rows?: (string | null)[][];
  /** What the server says at the end, such as "UPDATE 2". */
  tag?: string;
  error?: Failure;
  /** An error that only shows once everything is sent, as for a deferred constraint. */
  commitError?: Failure;
  copy?: "in" | "out";
  /** Runs until a cancel request, or until the client leaves when it is "queued". */
  runs?: true | "queued";
  /** Runs until this settles. */
  until?: Promise<unknown> | undefined;
  /** How many cancel requests come too early to have an effect. */
  deaf?: number;
  /** How many notices of 10 kB come first. */
  notices?: number;
};
type Login = {
  /** Sends authentication requests at once, each with its code and what follows. */
  ask(...requests: [code: number, text?: string][]): void;
  /** What the client answers next. Never settles when it says nothing more. */
  heard(): Promise<string>;
  /** Lets the client in. */
  welcome(): void;
  /** Sends requests like `ask` and then acts as if the client were in, without ever saying so. */
  skip(...requests: [code: number, text?: string][]): void;
  fail(error: Failure): void;
};
type Options = {
  databases?: string[];
  /** Databases that refuse everyone. */
  closed?: string[];
  password?: string;
  /** What it says to anyone who connects. */
  refuses?: Failure;
  /** Makes it offer TLS. */
  tls?: { key: string; cert: string };
  /** Replaces the login, for a server that has its own idea of one. */
  login?: (server: Login) => Promise<void>;
  /** Delays an answer about types, of a statement's parameters or with Runnel's own SQL. */
  thinks?: (sql: string) => Promise<unknown> | undefined;
  tables?: unknown;
  describe?: (table: string) => unknown;
  /** The types of a statement's parameters. */
  types?: (sql: string) => number[];
  query?: (sql: string, params: (string | null)[]) => Answer;
};

/** The types the tests use, by object ID. An array and a domain say what they are of. */
const TYPES: Record<number, { name: string; kind?: Step["kind"]; of?: number }> = {
  16: { name: "boolean" },
  17: { name: "bytea" },
  20: { name: "bigint" },
  23: { name: "integer" },
  25: { name: "text" },
  701: { name: "double precision" },
  1184: { name: "timestamp with time zone" },
  1700: { name: "numeric" },
  3802: { name: "jsonb" },
  1009: { name: "text[]", kind: "array", of: 25 },
  1016: { name: "bigint[]", kind: "array", of: 20 },
  20001: { name: "document", kind: "domain", of: 3802 },
  20002: { name: "document[]", kind: "array", of: 20001 },
  20003: { name: "mood[]", kind: "array", of: 20004 },
  20004: { name: "mood" },
};
function walk(oid: number, column: number): Step[] {
  const { name = "unknown", kind = "plain", of } = TYPES[oid] ?? {};
  return [{ column, name, oid, kind, delimiter: "," }, ...(of ? walk(of, column) : [])];
}
const steps = (oids: string) =>
  (oids.match(/\d+/g) ?? []).flatMap((oid, index) => walk(Number(oid), index + 1));

const int16 = (value: number) => {
  const bytes = Buffer.alloc(2);
  bytes.writeInt16BE(value);
  return bytes;
};
const int32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};
const text = (value: string) => Buffer.from(`${value}\0`);
const frame = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);
};
const errorFrame = ({ code, message, ...fields }: Failure) =>
  frame(
    "E",
    ...Object.entries({ S: "ERROR", V: "ERROR", C: code, M: message, ...fields }).map(
      ([field, value]) => text(`${field}${value}`)
    ),
    Buffer.from([0])
  );
const notice = frame("N", text("SNOTICE"), text(`M${"x".repeat(10_000)}`), Buffer.from([0]));
const json = (value: unknown): Answer => ({
  columns: [{ name: "value", type: 114 }],
  rows: [[value === null ? null : JSON.stringify(value)]],
});

/** Easy to find wherever it shouldn't be. */
export const cancelKey = (client: number) => 1_000_000_000 + client;

/** Just enough of Postgres to answer Runnel. `scripts/check-postgres.mjs` uses the real one. */
export async function postgres(t: TestContext, options: Options = {}) {
  const { databases = ["postgres", "shop"], closed = [] } = options;
  const startups: Record<string, string>[] = [];
  /** Every statement in order, each with the connection it came over. */
  const statements: { client: number; sql: string; mark: string; params: (string | null)[] }[] = [];
  /** The parameters of END_SESSIONS each time. */
  const ended: { client: number; params: (string | null)[] }[] = [];
  /** How many rows each portal was asked for. */
  const fetches: number[] = [];
  const events = new EventEmitter();
  const sockets = new Set<Socket>();
  const running = new Map<number, () => void>();
  let clients = 0;
  let encryptionRequests = 0;
  let encrypted = 0;
  let passwords = 0;
  let described = 0;

  function answer(sql: string, params: (string | null)[], db: string, client: number): Answer {
    if (sql === END_SESSIONS) {
      ended.push({ client, params });
      events.emit("ended", client);
      return json(null);
    }
    if (sql === DATABASES) return json(databases.map((name) => ({ name, current: name === db })));
    // Runnel's own settings.
    if (sql.includes("pg_catalog.set_config")) return {};
    if (sql === TABLES) return json(options.tables ?? [{ name: "items", type: "table" }]);
    if (sql === TABLE) {
      const found = options.describe?.(String(params[0])) ?? null;
      return found && typeof found === "object" && "error" in found
        ? (found as Answer)
        : json(found);
    }
    if (sql === TYPE_STEPS)
      return { ...json(steps(String(params[0]))), until: options.thinks?.(sql) };
    return options.query?.(sql, params) ?? { columns: [{ name: "n", type: 23 }], rows: [["1"]] };
  }

  function serve(raw: Socket) {
    let socket = raw;
    const client = ++clients;
    let db = "";
    let input = Buffer.alloc(0);
    let started = false;
    let transaction = "I";
    let failed = false;
    let sql = "";
    /** What a script's statements have in front of them, or after a hint for the planner. */
    let mark = "";
    const read = (text: string) => {
      const [, hint = "", found = "", rest = ""] =
        /^(\/\*\+.*?\*\/)?(\/\*runnel-[\da-f-]{36}\*\/)?([\s\S]*)$/.exec(text) ?? [];
      mark = found;
      return hint + rest;
    };
    let params: (string | null)[] = [];
    let current: Answer = {};
    let sent = 0;
    /** A statement without the extended protocol, and what follows it. */
    let simple = false;
    let after = () => {};
    /** Like the real one, it reads nothing more while a statement runs. */
    let busy = false;
    let listening = (_said: string) => {};
    const ready = () => frame("Z", Buffer.from(transaction));
    const session = () => frame("K", int32(client), int32(cancelKey(client)));
    const fail = (error: Failure) => {
      failed = true;
      const { P: position } = error;
      if (position) error = { ...error, P: String(Number(position) + mark.length) };
      socket.write(errorFrame(error));
    };

    function startup(body: Buffer) {
      const code = body.readInt32BE(0);
      if (code === 80877103) {
        encryptionRequests++;
        if (!options.tls) return raw.write("N");
        raw.write("S");
        raw.off("data", receive);
        socket = new TLSSocket(raw, { isServer: true, ...options.tls });
        socket.on("error", () => raw.destroy());
        return socket.on("data", receive);
      }
      if (code === 80877102) {
        const pid = body.readInt32BE(4);
        if (body.readInt32BE(8) === cancelKey(pid)) running.get(pid)?.();
        events.emit("cancel", pid);
        return socket.end();
      }
      const words = body.toString("utf8", 4).split("\0");
      const settings: Record<string, string> = {};
      for (let i = 0; words[i]; i += 2) settings[words[i] ?? ""] = words[i + 1] ?? "";
      startups.push(settings);
      if (socket !== raw) encrypted++;
      ({ database: db = "" } = settings);
      started = true;
      if (options.refuses) return socket.end(errorFrame(options.refuses));
      const requested = (requests: [code: number, text?: string][]) =>
        requests.map(([code, said = ""]) => frame("R", int32(code), Buffer.from(said)));
      if (options.login)
        return void options.login({
          ask: (...requests) => socket.write(Buffer.concat(requested(requests))),
          skip: (...requests) =>
            socket.write(Buffer.concat([...requested(requests), session(), ready()])),
          heard: () => new Promise((resolve) => (listening = resolve)),
          welcome: enter,
          fail: (error) => socket.end(errorFrame(error)),
        });
      if (options.password === undefined) enter();
      else socket.write(frame("R", int32(3)));
    }
    function enter(password = options.password) {
      if (password !== options.password)
        return socket.end(errorFrame({ code: "28P01", message: `no entry for "${password}"` }));
      if (!databases.includes(db))
        return socket.end(errorFrame({ code: "3D000", message: `no database "${db}"` }));
      if (closed.includes(db))
        return socket.end(errorFrame({ code: "42501", message: `keep out of "${db}"` }));
      socket.write(Buffer.concat([frame("R", int32(0)), session(), ready()]));
    }
    function goOn() {
      if (simple) after();
      proceed();
    }
    function hold(wait: Promise<unknown>, then: () => unknown) {
      busy = true;
      events.emit("running", client);
      void wait.then(() => {
        then();
        goOn();
      });
    }
    function execute(limit: number): unknown {
      const { columns, rows = [], tag, error, copy, runs, until, notices = 0 } = current;
      if (until) {
        current = { ...current, until: undefined };
        return hold(until, () => execute(limit));
      }
      fetches.push(limit);
      for (let i = 0; i < notices; i++) socket.write(notice);
      if (error) return fail(error);
      if (copy === "out" && simple)
        socket.write(
          Buffer.concat([
            frame("H", Buffer.from([0, 0, 0])),
            frame("d", Buffer.from("1\n")),
            frame("c"),
          ])
        );
      else if (copy) return socket.write(frame(copy === "in" ? "G" : "H", Buffer.from([0, 0, 0])));
      if (runs) {
        busy = true;
        events.emit("running", client);
        let { deaf = 0 } = current;
        if (runs === true)
          running.set(client, () => {
            if (deaf-- > 0) return;
            fail({ code: "57014", message: "canceling statement" });
            goOn();
          });
        return;
      }
      const batch = limit ? rows.slice(sent, sent + limit) : rows.slice(sent);
      sent += batch.length;
      for (const row of batch)
        socket.write(
          frame(
            "D",
            int16(row.length),
            ...row.flatMap((value) =>
              value === null ? [int32(-1)] : [int32(Buffer.byteLength(value)), Buffer.from(value)]
            )
          )
        );
      // Like the real one, it only notices the end when it was asked for more than there is.
      if (limit && batch.length === limit) socket.write(frame("s"));
      else socket.write(frame("C", text(tag ?? (columns ? `SELECT ${rows.length}` : "DONE"))));
    }
    function describe({ columns }: Answer) {
      if (!columns) return socket.write(frame("n"));
      return socket.write(
        frame(
          "T",
          int16(columns.length),
          ...columns.flatMap(({ name, type }) => [
            text(name),
            int32(0),
            int16(0),
            int32(type),
            int16(-1),
            int32(-1),
            int16(0),
          ])
        )
      );
    }
    function begins() {
      if (transaction === "E" && !/^(rollback|commit)/i.test(sql))
        return fail({ code: "25P02", message: "current transaction is aborted" });
      if (/^begin/i.test(sql)) transaction = "T";
      if (/^(rollback|commit|discard)/i.test(sql)) transaction = "I";
    }
    /** The end of a statement, or of several in one message, which only stop at an error. */
    function finish() {
      if (current.commitError && !failed) socket.write(errorFrame(current.commitError));
      if (failed && transaction === "T") transaction = "E";
      failed = false;
      current = {};
      simple = false;
      socket.write(ready());
    }
    function several(rest: string[]): unknown {
      const [next, ...later] = rest;
      if (next === undefined || failed) return finish();
      sql = next;
      statements.push({ client, sql, mark, params: [] });
      current = answer(sql, [], db, client);
      sent = 0;
      simple = true;
      after = () => several(later);
      begins();
      if (!failed && current.columns) describe(current);
      if (!failed) execute(0);
      // A COPY from the client goes on when that says so.
      if (!busy && (failed || current.copy !== "in")) after();
    }
    function message(type: string, body: Buffer) {
      if (type === "Q") {
        const said = read(body.toString("utf8", 0, body.length - 1));
        return several(
          /^(begin|insert).*;/i.test(said) ? said.split(/;\s*/).filter(Boolean) : [said]
        );
      }
      if (type === "S") return finish();
      // The client gives up on its COPY.
      if (type === "f") {
        fail({ code: "57014", message: "COPY from stdin failed" });
        return after();
      }
      if (failed) return;
      if (type === "p") {
        passwords++;
        if (options.login) return listening(body.toString("latin1"));
        return enter(body.toString("utf8", 0, body.length - 1));
      }
      if (type === "P") {
        const start = body.indexOf(0) + 1;
        sql = read(body.toString("utf8", start, body.indexOf(0, start)));
        return socket.write(frame("1"));
      }
      if (type === "B") {
        // No parameter formats, because Runnel sends text only.
        let at = 2;
        const formats = body.readInt16BE(at);
        at += 2 + 2 * formats;
        const count = body.readInt16BE(at);
        at += 2;
        params = Array.from({ length: count }, () => {
          const size = body.readInt32BE(at);
          at += 4;
          if (size < 0) return null;
          at += size;
          return body.toString("utf8", at - size, at);
        });
        statements.push({ client, sql, mark, params });
        current = answer(sql, params, db, client);
        sent = 0;
        begins();
        return failed ? undefined : socket.write(frame("2"));
      }
      if (type === "D") {
        if (body.toString("latin1", 0, 1) === "S") {
          described++;
          const types = options.types?.(sql) ?? [];
          const said = Buffer.concat([
            frame("t", int16(types.length), ...types.map(int32)),
            frame("n"),
          ]);
          const thought = options.thinks?.(sql);
          return thought ? hold(thought, () => socket.write(said)) : socket.write(said);
        }
        return describe(current);
      }
      if (type === "E") return execute(body.readInt32BE(body.indexOf(0) + 1));
      if (type === "X") return socket.end();
    }
    function proceed() {
      busy = false;
      while (!busy) {
        const header = started ? 1 : 0;
        if (input.length < header + 4) return;
        const end = header + input.readInt32BE(header);
        if (input.length < end) return;
        const type = input.toString("latin1", 0, header);
        const body = input.subarray(header + 4, end);
        input = input.subarray(end);
        if (started) message(type, body);
        else startup(body);
      }
    }
    function receive(chunk: Buffer) {
      input = Buffer.concat([input, chunk]);
      if (!busy) proceed();
    }
    raw.on("data", receive);
    raw.once("close", () => {
      running.delete(client);
      events.emit("close", client);
    });
  }

  const server = createServer((socket) => {
    socket.unref();
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    serve(socket);
  });
  // A failed hook skips the ones after it. Do not let that keep the test process running.
  server.unref();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await server[Symbol.asyncDispose]();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No TCP port");
  return {
    port: address.port,
    /** For a user called "agent". */
    uri: (rest = "/shop", password = options.password ?? "hunter2") =>
      `postgres://agent:${encodeURIComponent(password)}@127.0.0.1:${address.port}${rest}`,
    startups,
    statements,
    ended,
    fetches,
    events,
    encryptionRequests: () => encryptionRequests,
    /** How many startups came over TLS. */
    encrypted: () => encrypted,
    /** How often a client answered a login. */
    passwords: () => passwords,
    /** How often a client asked for a statement's parameters. */
    described: () => described,
    /** What agents asked, without Runnel's own statements. */
    asked: () =>
      statements.filter(
        ({ sql }) => !sql.includes("pg_catalog.") && !/^(discard|rollback)/.test(sql)
      ),
  };
}
