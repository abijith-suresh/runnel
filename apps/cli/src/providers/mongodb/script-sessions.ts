import { createRequire } from "node:module";
import { Binary, type Document, MongoClient, type MongoClientOptions } from "mongodb";
import { createMongoPool } from "./pool.js";

export type ScriptSession = { uri: string; id: string };
const cleanupCommands = new Set(["killSessions", "endSessions", "abortTransaction", "killCursors"]);
const connectionCommands = /^(hello|ismaster|sasl.*|authenticate|getnonce)$/i;

export function sessionId(command: Document): string | undefined {
  const id = command["lsid"]?.id;
  return id instanceof Binary && id.sub_type === Binary.SUBTYPE_UUID
    ? Buffer.from(id.buffer).toString("base64")
    : undefined;
}

export async function killScriptSessions(client: Pick<MongoClient, "db">, ids: Iterable<string>) {
  const sessions = Array.from(ids, (id) => ({
    id: new Binary(Buffer.from(id, "base64"), Binary.SUBTYPE_UUID),
  }));
  for (let index = 0; index < sessions.length; index += 1000)
    await client
      .db("admin")
      .command(
        { killSessions: sessions.slice(index, index + 1000), maxTimeMS: 1000 },
        { signal: AbortSignal.timeout(1500) }
      );
}

export async function cleanupInterruptedScript(sessions: Iterable<ScriptSession>) {
  const targets = new Map<string, Set<string>>();
  for (const { uri, id } of sessions) {
    const ids = targets.get(uri) ?? new Set<string>();
    ids.add(id);
    targets.set(uri, ids);
  }
  return Promise.allSettled(
    Array.from(targets, async ([uri, ids]) => {
      const client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 1000,
        connectTimeoutMS: 1000,
        socketTimeoutMS: 1000,
      });
      try {
        await killScriptSessions(client, ids);
      } finally {
        await client.close();
      }
    })
  );
}

// mongodb 7.9.1 ignores timeoutMS. Apply the absolute deadline at the last
// point before encoding. This hook lives only in the disposable script thread.
export function scriptCommandDeadline(deadline: number | undefined) {
  const require = createRequire(import.meta.url);
  const { Connection } = require("mongodb/lib/cmap/connection.js") as {
    Connection: {
      prototype: {
        prepareCommand(
          this: { established: boolean },
          db: string,
          command: Document,
          options: unknown
        ): unknown;
      };
    };
  };
  const prototype = Connection.prototype;
  const prepare = prototype.prepareCommand;
  let closing = false;
  prototype.prepareCommand = function (db, command, options) {
    const name = Object.keys(command)[0] ?? "";
    if (cleanupCommands.has(name) || !this.established || connectionCommands.test(name))
      return prepare.call(this, db, command, options);
    if (closing) throw new Error("The script operation has ended.");
    if (deadline === undefined) return prepare.call(this, db, command, options);
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error("The script deadline expired.");
    // Ordinary getMore rejects maxTimeMS. Retain the caller's await time for
    // tailable cursors. Session cleanup covers an outstanding getMore.
    if (name === "getMore") return prepare.call(this, db, command, options);
    const requested = command["maxTimeMS"];
    const maxTimeMS =
      typeof requested === "number" && requested > 0 ? Math.min(requested, remaining) : remaining;
    return prepare.call(this, db, { ...command, maxTimeMS }, options);
  };
  return () => {
    closing = true;
  };
}

type ScriptClient = Pick<MongoClient, "db" | "close" | "on">;
export function createScriptMongoPool(
  deadline: number | undefined,
  reportSession: (session: ScriptSession) => void,
  factory: (uri: string, options: MongoClientOptions) => ScriptClient = (uri, options) =>
    new MongoClient(uri, options)
) {
  return createMongoPool((uri, defaults) => {
    const remaining = deadline === undefined ? 0 : Math.ceil(deadline - performance.now());
    if (deadline !== undefined && remaining <= 0) throw new Error("The script deadline expired.");
    const client = factory(uri, { ...defaults, timeoutMS: remaining, monitorCommands: true });
    const ids = new Set<string>();
    client.on(
      "commandStarted",
      ({ command, commandName }: { command: Document; commandName: string }) => {
        if (cleanupCommands.has(commandName)) return;
        const id = sessionId(command);
        if (!id || ids.has(id)) return;
        ids.add(id);
        reportSession({ uri, id });
      }
    );
    return {
      db: client.db.bind(client),
      async close() {
        try {
          await killScriptSessions(client, ids);
        } finally {
          await client.close();
        }
      },
    };
  });
}
