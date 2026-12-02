import { Worker } from "node:worker_threads";
import type { ScriptSession } from "./providers/mongodb/script-sessions.js";
import type { ScriptOperation } from "./script-runner.js";
import { decodeRequest, failure, type WorkerResult } from "./worker-protocol.js";

export function startScriptChild(entrypoint = new URL("./script-thread.js", import.meta.url)) {
  if (!process.send) throw new Error("Missing supervisor channel");
  const send = process.send.bind(process);
  let active:
    | {
        thread: Worker;
        done: Promise<void>;
        finish(result: WorkerResult, cleaned: boolean): Promise<void>;
      }
    | undefined;
  let stopping = false;
  function run(id: string, request: ScriptOperation) {
    const thread = new Worker(entrypoint, {
      workerData: {
        request,
        deadline: request.timeoutMs === 0 ? undefined : performance.now() + request.timeoutMs,
      },
    });
    const done = Promise.withResolvers<void>();
    const sessions: ScriptSession[] = [];
    let finishing = false;
    const finish = async (result: WorkerResult, cleaned: boolean) => {
      if (finishing) return;
      finishing = true;
      await thread.terminate();
      if (!cleaned && sessions.length) {
        const { cleanupInterruptedScript } = await import("./providers/mongodb/script-sessions.js");
        const cleanup = await cleanupInterruptedScript(sessions);
        if (cleanup.some((outcome) => outcome.status === "rejected"))
          result = failure("ScriptFailed");
      }
      active = undefined;
      done.resolve();
      if (!stopping) send({ type: "result", id, result });
    };
    thread.on(
      "message",
      (message: { session: ScriptSession } | { result: WorkerResult; cleaned: boolean }) => {
        if ("session" in message) sessions.push(message.session);
        else void finish(message.result, message.cleaned);
      }
    );
    thread.once("error", () => void finish(failure("ScriptFailed"), false));
    thread.once("exit", () => void finish(failure("ScriptFailed"), false));
    active = { thread, done: done.promise, finish };
  }
  async function stop(id?: string) {
    if (stopping) return;
    stopping = true;
    const current = active;
    if (current) {
      current.thread.postMessage("cancel");
      // A blocked JS thread cannot run its own cleanup. Let it handle the
      // signal first, then terminate it and use the sessions it reported.
      const terminate = setTimeout(
        () => void current.finish(failure("OperationCancelled"), false),
        250
      );
      await current.done;
      clearTimeout(terminate);
    }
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
  process.on("disconnect", () => void stop());
  send({ type: "ready" });
}

if (import.meta.main) startScriptChild();
