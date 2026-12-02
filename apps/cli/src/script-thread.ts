import { parentPort, workerData } from "node:worker_threads";
import { catalogDirectory } from "./catalog.js";
import type { ScriptOperation } from "./script-runner.js";
import { workerOperations } from "./worker-operations.js";
import { failure } from "./worker-protocol.js";

export async function executeScriptThread(operations: ReturnType<typeof workerOperations>) {
  if (!parentPort) throw new Error("Missing script worker port");
  const { request, deadline } = workerData as { request: ScriptOperation; deadline?: number };
  const controller = new AbortController();
  parentPort.once("message", () => controller.abort());
  const result = await operations.execute(request, controller.signal, deadline);
  try {
    await operations.close();
    parentPort.postMessage(result);
  } catch {
    parentPort.postMessage(failure("ScriptFailed"));
  }
}

if (import.meta.main) await executeScriptThread(workerOperations(catalogDirectory()));
