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
import type { StartScript } from "../../provider.ts";
import { database, failure, openClient } from "../client.ts";
import { protectScriptHandles } from "./membrane.ts";
import { encode } from "./result.ts";

export const startScript: StartScript = ({ active, deadline }) => {
  const sessions = new WeakMap<MongoClient, (id: string) => void>();
  const ids = new Set<string>();
  const { wrap } = protectScriptHandles();

  // mongodb 7.10 ignores timeoutMS. Drop the deadline override when the driver
  // sends maxTimeMS bounded by the remaining script time, even after selection.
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
    const report = options.session && sessions.get(options.session.client);
    if (report && lsid?.id instanceof BSON.Binary) {
      const id = lsid.id.toUUID().toHexString();
      if (!ids.has(id)) {
        ids.add(id);
        report(id);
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

  return {
    context: { bson: BSON },
    encode,
    failure,
    open(uri, session) {
      const client = openClient(uri);
      sessions.set(client, session);
      return (db) => wrap(database(client, db));
    },
  };
};
