import {
  type MessagePort,
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";
import type { ConnectionTargetRequest } from "./core/target.js";
import { isErrorCode } from "./error-codes.js";
import { QueryError } from "./query-input.js";
import {
  decodeScriptData,
  encodeScriptData,
  type HandleDescription,
  type ScriptCall,
  type ScriptReply,
} from "./script-handles.js";
import { createScriptRunner, prepareScript, type ScriptOperation } from "./script-runner.js";
import { databaseFailure } from "./worker-operations.js";
import { bounded, failure } from "./worker-protocol.js";

const port = parentPort;
if (!port) throw new Error("Missing script port");
const { request, syncPort, wake, deadline } = workerData as {
  request: ScriptOperation;
  deadline?: number;
  syncPort: MessagePort;
  wake: Int32Array<SharedArrayBuffer>;
};
const post = port.postMessage.bind(port);
const runner = createScriptRunner();
const pending = new Map<number, (reply: ScriptReply) => void>();
let sequence = 0;
port.on("message", (message: { id: number; reply: ScriptReply } | { cancel: true }) => {
  if ("cancel" in message) {
    runner.close();
    return;
  }
  pending.get(message.id)?.(message.reply);
  pending.delete(message.id);
});

const unwrap = (reply: ScriptReply) => {
  if (!reply.ok) {
    const code = isErrorCode(reply.error.code) ? reply.error.code : "ScriptFailed";
    const error = new QueryError(code, reply.error.message);
    brokerErrors.set(error, reply.error);
    throw error;
  }
  return reply.value;
};
const brokerErrors = new WeakMap<QueryError, { code: string; message: string }>();
function call(input: ScriptCall, sync: true): ReturnType<typeof unwrap>;
function call(input: ScriptCall, sync?: false): Promise<ReturnType<typeof unwrap>>;
function call(input: ScriptCall, sync = false) {
  bounded(input);
  const id = sequence++;
  if (sync) {
    // Driver methods such as collection() and find() return synchronously.
    // Only this execution thread waits. The broker and supervisor stay responsive.
    Atomics.store(wake, 0, 0);
    post({ id, input, sync });
    Atomics.wait(wake, 0, 0);
    const message = receiveMessageOnPort(syncPort);
    if (!message) throw new QueryError("ScriptFailed");
    return unwrap(message.message as ScriptReply);
  }
  const task = new Promise<ScriptReply>((resolve) => {
    pending.set(id, resolve);
    post({ id, input, sync });
  }).then(unwrap);
  // The operation can end while a caller has an unawaited command in flight.
  void task.catch(() => {});
  return task;
}

function proxy(description: HandleDescription): object {
  const handle: Record<string, unknown> = Object.assign(
    Object.create(null),
    description.properties
  );
  const input = (method: string, args: unknown[]) => ({
    handle: description.id,
    method,
    // BSON arrays coerce undefined to null. An indexed document preserves the
    // driver's defaults when a script skips an optional argument.
    args: encodeScriptData({
      ...Object.fromEntries(
        args.map((arg, index) => {
          if (
            arg &&
            typeof arg === "object" &&
            "signal" in arg &&
            arg.signal instanceof AbortSignal
          ) {
            const { signal, ...options } = arg;
            signal.throwIfAborted();
            return [index, options];
          }
          return [index, arg];
        })
      ),
      length: args.length,
    }),
  });
  const unpack = (value: ReturnType<typeof unwrap>): unknown =>
    "handle" in value ? proxy(value.handle) : decodeScriptData(value.data);
  for (const [name, kind] of Object.entries(description.methods)) {
    handle[name] =
      kind === "async"
        ? (...args: unknown[]) => {
            const task = call(input(name, args)).then(unpack);
            void task.catch(() => {});
            return task;
          }
        : (...args: unknown[]) => {
            const value = call(input(name, args), true);
            return kind === "self" ? handle : unpack(value);
          };
  }
  if (description.kind === "cursor") {
    Object.defineProperty(handle, Symbol.asyncIterator, {
      value: async function* () {
        try {
          for (;;) {
            const next = unpack(await call(input("next", [])));
            if (next == null) return;
            yield next;
          }
        } finally {
          await call(input("close", []));
        }
      },
    });
  }
  // A native handle is a capability, not a BSON document.
  return Object.freeze(Object.setPrototypeOf(handle, Handle.prototype));
}
class Handle {}

const connect = async (target: ConnectionTargetRequest) => {
  const result = await call({ connect: target });
  if (!("handle" in result) || !result.target) throw new QueryError("ScriptFailed");
  return { ...result.target, handle: proxy(result.handle) };
};
try {
  const { env, db, connection } = request;
  const result = await runner.execute(
    request,
    () =>
      connect({
        ...(env === undefined ? {} : { env }),
        ...(db === undefined ? {} : { db }),
        ...(connection === undefined ? {} : { connection }),
      }),
    async (target) => (await connect(target)).handle,
    prepareScript(request),
    deadline
  );
  post({ result });
} catch (error) {
  const known = error instanceof QueryError ? brokerErrors.get(error) : undefined;
  const result =
    known && isErrorCode(known.code) ? failure(known.code, known.message) : databaseFailure(error);
  post({
    result:
      !result.ok && result.error.code === "DatabaseOperationFailed"
        ? failure("ScriptFailed")
        : result,
  });
}
