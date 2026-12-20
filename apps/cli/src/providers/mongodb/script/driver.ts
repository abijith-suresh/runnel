import {
  AbstractCursor,
  Admin,
  AggregationCursor,
  BSON,
  ChangeStream,
  ClientSession,
  Collection,
  Db,
  ExplainableCursor,
  FindCursor,
  ListCollectionsCursor,
  ListIndexesCursor,
  MongoClient,
} from "mongodb";
import { Connection } from "mongodb/lib/cmap/connection.js";
import { ChangeStreamCursor } from "mongodb/lib/cursor/change_stream_cursor.js";
import { RunCommandCursor } from "mongodb/lib/cursor/run_command_cursor.js";
import { RunnelError } from "../../../protocol.ts";
import { readCredential } from "../../../server/credentials.ts";
import type { ScriptTarget } from "../../../server/scripts.ts";
import { openClient } from "../client.ts";
import { protectScriptHandles } from "./membrane.ts";

export function scriptDriver(
  signal: AbortSignal,
  deadline: number | null,
  report: (secretRef: string, id: string) => void
) {
  const clients = new Map<string, Promise<MongoClient>>();
  const references = new WeakMap<MongoClient, string>();
  const ids = new Set<string>();
  const { wrap } = protectScriptHandles();
  function active() {
    if (signal.aborted) throw new RunnelError("ScriptEnded");
    if (deadline !== null && Date.now() >= deadline) throw new RunnelError("ScriptTimedOut");
  }

  // mongodb 7.10 ignores timeoutMS. Apply the remaining budget just before encoding,
  // after server selection, and record the lsid before a command can reach MongoDB.
  const prepare = Connection.prototype.prepareCommand;
  Connection.prototype.prepareCommand = function (db, command, options) {
    const name = Object.keys(command)[0] ?? "";
    if (
      !this.established ||
      /^(hello|ismaster|sasl.*|authenticate|getnonce|killSessions|endSessions|abortTransaction|killCursors)$/i.test(
        name
      )
    )
      return prepare.call(this, db, command, options);
    active();
    // Ordinary getMore rejects maxTimeMS. Tailable cursors supply their own await time.
    if (deadline !== null && name !== "getMore") {
      const { maxTimeMS } = command;
      const remaining = Math.max(1, deadline - Date.now());
      command = {
        ...command,
        maxTimeMS:
          typeof maxTimeMS === "number" && maxTimeMS > 0
            ? Math.min(remaining, maxTimeMS)
            : remaining,
      };
    }
    const message = prepare.call(this, db, command, options);
    const { lsid } = message.command;
    const reference = options.session && references.get(options.session.client);
    if (reference && lsid?.id instanceof BSON.Binary) {
      const id = lsid.id.toUUID().toHexString();
      if (!ids.has(id)) {
        ids.add(id);
        report(reference, id);
      }
    }
    return message;
  };
  for (const driver of [
    Connection,
    ChangeStreamCursor,
    RunCommandCursor,
    AbstractCursor,
    Admin,
    AggregationCursor,
    ChangeStream,
    ClientSession,
    Collection,
    Db,
    ExplainableCursor,
    FindCursor,
    ListCollectionsCursor,
    ListIndexesCursor,
    MongoClient,
  ])
    Object.freeze(driver.prototype);

  async function open(reference: string) {
    const uri = await readCredential(reference);
    active();
    const client = openClient(uri);
    references.set(client, reference);
    return client;
  }
  async function database({ provider, secretRef, db }: ScriptTarget) {
    active();
    if (provider !== "mongodb") throw new RunnelError("ProviderUnsupported");
    let pending = clients.get(secretRef);
    if (!pending) {
      pending = open(secretRef);
      clients.set(secretRef, pending);
    }
    const client = await pending;
    active();
    return wrap(client.db(db));
  }
  return { database, active };
}
