import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { RunnelError } from "../src/protocol.ts";
import type { Provider, StartScript } from "../src/providers/provider.ts";

const { RUNNEL_HOME = "" } = process.env;
const databases = ["Order Items", "a.b$c", "é".repeat(128), "master"];
class SecondError extends Error {}

export const second: Provider = {
  hosts: (uri) => /Server=([^;]+)/.exec(uri)?.[1] ?? "",
  open: () => ({
    databases: async () => ({ databases, truncated: false }),
    tables: async () => ({ tables: [], truncated: false }),
    describe: async (db: string) => ({
      table: db,
      type: "table",
      columns: [],
      primaryKey: [],
      foreignKeys: [],
      checks: [],
      indexes: [],
    }),
    query: async () => ({ columns: [], rows: [], truncated: false }),
    endSessions: async (ids) => appendFileSync(join(RUNNEL_HOME, "ended"), `${ids.join()}\n`),
    close: async () => {},
  }),
};

export const startScript: StartScript = ({ active }) => ({
  open(uri, session) {
    // Its error has the whole string in `input`, as a careless driver's would.
    if (uri.includes("Broken=open")) new URL(uri);
    return (db) => {
      if (uri.includes("Broken=handle")) throw new SecondError(uri, { cause: { uri } });
      if (uri.includes("Broken=later")) return Promise.reject(new SecondError(uri));
      return {
        db,
        query(sql: string) {
          active();
          session(sql);
          if (sql === "bad") throw new SecondError();
          return [db, sql];
        },
      };
    };
  },
  context: { second: true },
  encode: (value) => ({ second: JSON.parse(JSON.stringify(value)) }),
  failure: (error) =>
    error instanceof SecondError ? new RunnelError("PermissionDenied") : undefined,
});
