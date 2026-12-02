import { Worker } from "node:worker_threads";
import type { ScriptOperation } from "./script-runner.js";
import { decodeRequest, failure, type WorkerResult } from "./worker-protocol.js";

export function startScriptChild(entrypoint = new URL("./script-thread.js", import.meta.url)) {
  if (!process.send) throw new Error("Missing supervisor channel");
  const send = process.send.bind(process);
  let active: { thread: Worker; done: Promise<void> } | undefined;
  let stopping = false;
  function run(id: string, request: ScriptOperation) {
    const thread = new Worker(entrypoint, {
      workerData: {
        request,
        deadline: request.timeoutMs === 0 ? undefined : performance.now() + request.timeoutMs,
      },
    });
    const done = Promise.withResolvers<void>();
    let finishing = false;
    const finish = async (result: WorkerResult) => {
      if (finishing) return;
      finishing = true;
      await thread.terminate();
      active = undefined;
      done.resolve();
      if (!stopping) send({ type: "result", id, result });
    };
    thread.once("message", (result: WorkerResult) => void finish(result));
    thread.once("error", () => void finish(failure("ScriptFailed")));
    thread.once("exit", () => void finish(failure("ScriptFailed")));
    active = { thread, done: done.promise };
  }
  async function stop(id?: string) {
    if (stopping) return;
    stopping = true;
    active?.thread.postMessage("cancel");
    await active?.done;
    if (id && process.connected)
      send({ type: "shutdownComplete", id, closed: true }, () => process.exit(0));
    else process.exit(0);
  }
  process.on("message", (input) => {
    try {
      const message = decodeRequest(input);
      if (message.type === "shutdown") void stop(message.id);
      else if (!stopping && !active && message.request.operation === "run")
        run(message.id, message.request);
      else void stop();
    } catch {
      void stop();
    }
  });
  process.on("disconnect", () => process.exit(0));
  send({ type: "ready" });
}

if (import.meta.main) startScriptChild();
