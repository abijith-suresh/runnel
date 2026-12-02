import { MessageChannel, Worker } from "node:worker_threads";
import type { ScriptReply } from "./script-handles.js";
import type { ScriptOperation } from "./script-runner.js";
import { decodeRequest, failure, type WorkerResult } from "./worker-protocol.js";

if (!process.send) process.exit(1);
let active:
  | { id: string; cancel(): void; done: Promise<void>; reply(id: number, reply: ScriptReply): void }
  | undefined;
let stopping = false;
const send = process.send.bind(process);

function run(id: string, request: ScriptOperation) {
  const { port1, port2 } = new MessageChannel();
  const wake = new Int32Array(new SharedArrayBuffer(4));
  const thread = new Worker(new URL("./script-thread.js", import.meta.url), {
    workerData: {
      request,
      syncPort: port1,
      wake,
      deadline: request.timeoutMs === 0 ? undefined : performance.now() + request.timeoutMs,
    },
    transferList: [port1],
  });
  const done = Promise.withResolvers<void>();
  const sync = new Set<number>();
  let finishing = false;
  const finish = async (result: WorkerResult) => {
    if (finishing) return;
    finishing = true;
    await thread.terminate();
    port2.close();
    active = undefined;
    done.resolve();
    if (!stopping) send({ type: "result", id, result });
  };
  thread.on(
    "message",
    (message: { result: WorkerResult } | { id: number; input: unknown; sync: boolean }) => {
      if (finishing) return;
      if ("result" in message) void finish(message.result);
      else if (!stopping) {
        if (message.sync) sync.add(message.id);
        send({ type: "scriptCall", id, callId: message.id, input: message.input });
      }
    }
  );
  thread.on("error", () => void finish(failure("ScriptFailed")));
  thread.on("exit", () => void finish(failure("ScriptFailed")));
  return {
    id,
    done: done.promise,
    cancel() {
      thread.postMessage({ cancel: true });
    },
    reply(callId: number, reply: ScriptReply) {
      if (finishing || stopping) return;
      if (sync.delete(callId)) {
        port2.postMessage(reply);
        Atomics.store(wake, 0, 1);
        Atomics.notify(wake, 0);
      } else thread.postMessage({ id: callId, reply });
    },
  };
}

async function stop(id?: string) {
  if (stopping) return;
  stopping = true;
  active?.cancel();
  await active?.done;
  if (id && process.connected)
    send({ type: "shutdownComplete", id, closed: true }, () => process.exit(0));
  else process.exit(0);
}

process.on("message", (input) => {
  const replyMessage = input as {
    type?: string;
    id: string;
    callId: number;
    reply: ScriptReply;
  } | null;
  if (replyMessage?.type === "scriptReply") {
    const { id, callId, reply } = replyMessage;
    if (active && active.id === id) active.reply(callId, reply);
    return;
  }
  try {
    const message = decodeRequest(input);
    if (message.type === "shutdown") void stop(message.id);
    else if (!stopping && !active && message.request.operation === "run")
      active = run(message.id, message.request);
    else void stop();
  } catch {
    void stop();
  }
});
process.on("disconnect", () => process.exit(0));
send({ type: "ready" });
