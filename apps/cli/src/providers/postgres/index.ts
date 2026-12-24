import { setTimeout as delay } from "node:timers/promises";
import type Client from "pg/lib/client.js";
import { prepareValue } from "pg/lib/utils.js";
import {
  type Json,
  LIMITS,
  RunnelError,
  type TableDescription,
  type Tables,
} from "../../protocol.ts";
import type { Provider, SqlClient } from "../provider.ts";
import { unusable } from "../sql/errors.ts";
import { fit, parameters } from "../sql/rows.ts";
import { cancel, connect } from "./client.ts";
import { failure } from "./errors.ts";
import { makePool } from "./pool.ts";
import { DATABASES, END_SESSIONS, TABLE, TABLES } from "./schema.ts";
import { readSession } from "./session.ts";
import { execute } from "./statement.ts";
import { attempts } from "./tls.ts";
import { readUri } from "./uri.ts";
import { columns, exact, type Step, TYPE_STEPS, typeParameters } from "./values.ts";

/** One of Runnel's own statements, which all return one JSON value. */
async function read<T>(client: Client, sql: string, values: unknown[] = []) {
  const { rows, cut } = await execute(client, sql, values.map(prepareValue), 1);
  if (cut) throw new RunnelError("ResultTooLarge");
  return JSON.parse(rows[0]?.[0] ?? "null") as T | null;
}

function open(uri: string): SqlClient {
  const config = readUri(uri);
  const pools = new Map<string, ReturnType<typeof makePool>>();
  function pool(db: string) {
    const found = pools.get(db) ?? makePool((signal) => connect(config, db, signal));
    pools.set(db, found);
    return found;
  }
  /** Runs Runnel's own statements. */
  async function ask<A>(db: string, signal: AbortSignal, work: (client: Client) => Promise<A>) {
    try {
      return await pool(db).use(signal, false, work);
    } catch (error) {
      throw failure(error, "", config.leaks);
    }
  }

  async function listDatabases(db: string, signal: AbortSignal) {
    const names = await ask(db, signal, async (client) => {
      const found = await read<{ name: string; current: boolean }[]>(client, DATABASES);
      // PgBouncer can offer a database under another name, and only that one works.
      return (found ?? []).map(({ name, current }) => (current ? db : name)).sort();
    });
    return { databases: names.slice(0, LIMITS.names), truncated: names.length > LIMITS.names };
  }

  return {
    async databases(signal) {
      const { database, user } = config;
      const [first, second] = database === undefined ? ["postgres", user] : [database];
      try {
        return await listDatabases(first, signal).catch((error) => {
          const other = ["DatabaseNotFound", "PermissionDenied"].includes(error.code);
          if (!other || second === undefined) throw error;
          return listDatabases(second, signal);
        });
      } catch (error) {
        const { code } = error as RunnelError;
        // Any user may list the databases, so this is about the one we tried to open.
        if (code === "DatabaseNotFound" || code === "PermissionDenied")
          throw new RunnelError(
            "DatabaseNotFound",
            database === undefined
              ? "Add the name of a database that this user can open to the connection string."
              : "This user can't open the database that the connection string names, or there is none."
          );
        throw error;
      }
    },
    async tables(db, signal) {
      const found = await ask(db, signal, (client) =>
        read<Tables["tables"]>(client, TABLES, [LIMITS.names + 1])
      );
      const tables = found ?? [];
      return { tables: tables.slice(0, LIMITS.names), truncated: tables.length > LIMITS.names };
    },
    async describe(db, table, signal) {
      const found = await ask(db, signal, async (client) => {
        try {
          return await read<TableDescription>(client, TABLE, [table]);
        } catch (error) {
          // `to_regclass` fails for a malformed name, too many parts or another database in it.
          if (/^(0A000|22|4260)/.test((error as { code?: string }).code ?? "")) return null;
          throw error;
        }
      });
      if (found) return found;
      throw new RunnelError(
        "TableNotFound",
        "There is no table or view with that name. Write it as runnel tables does, with its quotes and schema."
      );
    },
    async query(db, { sql, params, limit = LIMITS.defaultDocuments }, signal) {
      const values = parameters(params);
      try {
        return await pool(db).use(signal, true, async (client) => {
          const { fields, rows, affected, cut } = await execute(client, sql, values, limit, signal);
          if (client.getTransactionStatus() !== "I")
            throw new RunnelError(
              "QueryInvalid",
              "Each query runs on its own, so it can't leave a transaction open. It was rolled back."
            );
          if (!fields.length)
            return {
              columns: [],
              rows: [],
              truncated: false,
              ...(affected === undefined ? {} : { affected }),
            };
          const steps = await read<Step[]>(client, TYPE_STEPS, typeParameters(fields));
          const typed = columns(fields, steps ?? [], exact);
          const converted = (function* () {
            for (const row of rows)
              yield typed.map(({ convert }, i): Json => {
                const text = row[i] ?? null;
                return text === null ? null : convert(text);
              });
          })();
          try {
            return {
              columns: typed.map(({ name, type }) => ({ name, type })),
              ...fit(converted, limit, cut),
            };
          } catch {
            throw new RunnelError("ResultInvalid");
          }
        });
      } catch (error) {
        const { code } = error as RunnelError;
        if (code === "ResultTooLarge" || code === "ResultInvalid") throw unusable(code);
        throw failure(error, sql, config.leaks);
      }
    },
    async cancelSessions(ids, signal) {
      const options = attempts(config);
      await Promise.all(
        ids.map(async (id) => {
          const { processID, secretKey, tls } = readSession(id).key;
          const ssl = options.find((ssl) => !!ssl === tls);
          const { host, port } = config;
          if (ssl !== undefined) await cancel({ host, port, ssl, processID, secretKey }, signal);
        })
      );
    },
    async endSessions(ids) {
      const sessions = Map.groupBy(ids.map(readSession), ({ db }) => db);
      const signal = AbortSignal.timeout(10000);
      await Promise.all(
        Array.from(sessions, async ([db, ended]) => {
          const marks = [...new Set(ended.map(({ mark }) => mark))];
          const end = () => ask(db, signal, (client) => read(client, END_SESSIONS, [marks]));
          // A statement can still be on its way when its client is gone, and the clients that are
          // gone can have left no free connection yet.
          await end().catch(() => {});
          await delay(250);
          await end();
        })
      );
    },
    async close() {
      await Promise.all(Array.from(pools.values(), (pool) => pool.close()));
    },
  };
}

export const postgres = {
  hosts: (uri) => readUri(uri).shown,
  open,
} satisfies Provider;
