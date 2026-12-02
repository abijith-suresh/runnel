import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import {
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
} from "mongodb";
import { catalogDirectory } from "./catalog.js";
import {
  createScriptMongoPool,
  type ScriptSession,
  scriptCommandDeadline,
} from "./providers/mongodb/script-sessions.js";
import type { ScriptOperation } from "./script-runner.js";
import { workerOperations } from "./worker-operations.js";
import { failure } from "./worker-protocol.js";

export async function executeScriptThread(
  open = (deadline: number | undefined, report: (session: ScriptSession) => void) =>
    workerOperations(catalogDirectory(), createScriptMongoPool(deadline, report))
) {
  const port = parentPort;
  if (!port) throw new Error("Missing script worker port");
  const { request, deadline } = workerData as { request: ScriptOperation; deadline?: number };
  const controller = new AbortController();
  const fence = scriptCommandDeadline(deadline);
  const operations = open(deadline, (session) => port.postMessage({ session }));
  const require = createRequire(import.meta.url);
  const { ChangeStreamCursor } = require("mongodb/lib/cursor/change_stream_cursor.js");
  const { RunCommandCursor } = require("mongodb/lib/cursor/run_command_cursor.js");
  for (const driverClass of [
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
    Object.freeze(driverClass.prototype);
  port.once("message", () => {
    fence();
    controller.abort();
  });
  const result = await operations.execute(request, controller.signal, deadline);
  fence();
  try {
    await operations.close();
    port.postMessage({ result, cleaned: true });
  } catch {
    port.postMessage({ result: failure("ScriptFailed"), cleaned: false });
  }
}

if (import.meta.main) await executeScriptThread();
