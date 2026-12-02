import * as Schema from "effect/Schema";
import type { ConnectionTargetRequest } from "./core/target.js";
import { QueryError } from "./query-input.js";
import {
  decodeScriptData,
  encodeScriptData,
  isScriptHandle,
  type ScriptHandle,
  type ScriptReply,
  type ScriptValue,
} from "./script-handles.js";
import { bounded, failure, type WorkerResult } from "./worker-protocol.js";

const text = Schema.String.check(Schema.isMaxLength(1024));
const decode = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({
      connect: Schema.Struct({
        env: Schema.optionalKey(text),
        connection: Schema.optionalKey(text),
        db: Schema.optionalKey(text),
      }),
    }),
    Schema.Struct({ handle: Schema.Number, method: text, args: Schema.String }),
  ]),
  { onExcessProperty: "error" }
);

type OpenedHandle = {
  handle: ScriptHandle;
  env: string;
  db: string;
  mapError(error: unknown): WorkerResult;
};

export function createScriptBroker(
  open: (target: ConnectionTargetRequest, signal: AbortSignal) => Promise<OpenedHandle>,
  mapError: (error: unknown) => WorkerResult,
  attached: AbortSignal
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, attached]);
  const handles: Array<Pick<OpenedHandle, "handle" | "mapError">> = [];
  const pending = new Set<Promise<ScriptReply>>();

  async function invoke(input: unknown): Promise<ScriptReply> {
    let map = mapError;
    try {
      signal.throwIfAborted();
      let call: ReturnType<typeof decode>;
      try {
        bounded(input);
        call = decode(input);
      } catch {
        throw new QueryError("RequestInvalid");
      }
      let result: unknown;
      let target: { env: string; db: string } | undefined;
      if ("connect" in call) {
        const opened = await open(call.connect, signal);
        result = opened.handle;
        target = { env: opened.env, db: opened.db };
        map = opened.mapError;
      } else {
        const entry = handles[call.handle];
        const method =
          entry && Object.hasOwn(entry.handle.methods, call.method)
            ? entry.handle.methods[call.method]
            : undefined;
        if (!entry || !method) throw new QueryError("ProviderOperationUnsupported");
        const args = decodeScriptData(call.args);
        if (
          !args ||
          typeof args !== "object" ||
          !("length" in args) ||
          typeof args.length !== "number" ||
          !Number.isSafeInteger(args.length) ||
          args.length < 0 ||
          args.length > 65535
        )
          throw new QueryError("InputInvalid");
        map = entry.mapError;
        result = await method.invoke(
          Array.from({ length: args.length }, (_, index) => Reflect.get(args, index))
        );
      }
      let value: ScriptValue;
      if (isScriptHandle(result)) {
        const id = handles.push({ handle: result, mapError: map }) - 1;
        value = {
          ...(target ? { target } : {}),
          handle: {
            id,
            kind: result.kind,
            properties: result.properties,
            methods: Object.fromEntries(
              Object.entries(result.methods).map(([name, method]) => [
                name,
                method.chain ?? "async",
              ])
            ),
          },
        };
      } else value = { data: encodeScriptData(result) };
      signal.throwIfAborted();
      try {
        bounded({ type: "scriptReply", value });
      } catch {
        throw new QueryError("ResultTooLarge");
      }
      return { ok: true, value };
    } catch (err) {
      const mapped = signal.aborted ? failure("ScriptScopeEnded") : map(err);
      return { ok: false, error: (mapped.ok ? failure("ScriptFailed") : mapped).error };
    }
  }

  return {
    call(input: unknown) {
      const task = invoke(input);
      pending.add(task);
      void task.then(() => pending.delete(task));
      return task;
    },
    async close() {
      controller.abort();
      await Promise.allSettled([...pending]);
      await Promise.allSettled(handles.map(async ({ handle }) => handle.close?.()));
      handles.length = 0;
    },
  };
}
