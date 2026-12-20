import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { types } from "node:util";
import { BSON } from "mongodb";
import { ERRORS, LIMITS, RunnelError, type Target } from "../../../protocol.ts";
import type { FromScript, ScriptTarget, ToScript } from "../../../server/scripts.ts";
import { failure } from "../client.ts";
import { scriptDriver } from "./driver.ts";
import { result } from "./result.ts";

const send = process.send?.bind(process);
if (!send) throw new RunnelError("ScriptFailed");
delete process.send;
const controller = new AbortController();
const pending = new Map<number, PromiseWithResolvers<ScriptTarget>>();
let nextId = 0;

async function source(path: string) {
  try {
    const canonical = await realpath(path);
    const file = await open(canonical, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > LIMITS.messageBytes)
        throw new RunnelError("ScriptUnavailable");
      const bytes = Buffer.alloc(info.size + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== info.size) throw new RunnelError("ScriptUnavailable");
      return { canonical, bytes };
    } finally {
      await file.close();
    }
  } catch {
    throw new RunnelError("ScriptUnavailable");
  }
}

async function run({ input, deadline }: Extract<ToScript, { type: "run" }>) {
  const { path, args, format, target } = input;
  const { signal } = controller;
  const { database, active } = scriptDriver(signal, deadline, (secretRef, id) =>
    send?.({ type: "session", secretRef, id } satisfies FromScript)
  );
  if (!isAbsolute(path) || !/\.(?:mjs|js)$/.test(path)) throw new RunnelError("ScriptUnavailable");
  active();
  const entry = await source(path);
  const db = await database(target);
  const script = await import(pathToFileURL(entry.canonical).href).catch(() => {
    throw new RunnelError("ScriptInvalid");
  });
  const current = await source(path);
  if (current.canonical !== entry.canonical || !current.bytes.equals(entry.bytes))
    throw new RunnelError("ScriptChanged");
  if (typeof script.default !== "function") throw new RunnelError("ScriptInvalid");

  async function connect(target: Target) {
    active();
    if (
      !target ||
      typeof target !== "object" ||
      Array.isArray(target) ||
      Object.entries(target).some(
        ([key, value]) =>
          !["env", "connection", "db"].includes(key) ||
          typeof value !== "string" ||
          value.length > 1024
      )
    )
      throw new RunnelError("InputInvalid");
    const id = ++nextId;
    const request = Promise.withResolvers<ScriptTarget>();
    pending.set(id, request);
    send?.({ type: "connect", id, target } satisfies FromScript);
    return database(await request.promise);
  }

  active();
  const returned: unknown = script.default({ db, args, bson: BSON, signal, connect });
  const value = types.isPromise(returned) ? await returned : returned;
  active();
  controller.abort();
  return result(value, format);
}

process.once("disconnect", () => process.exit(1));
process.on("message", async (message: ToScript) => {
  if (message.type === "stop") return controller.abort();
  if (message.type !== "run") {
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.type === "resolved") request?.resolve(message.target);
    else request?.reject(new RunnelError(message.code));
    return;
  }

  let reply: FromScript;
  try {
    reply = { type: "result", value: await run(message) };
  } catch (error) {
    controller.abort();
    const { code } = failure(error, "ScriptFailed");
    reply = {
      type: "error",
      code: typeof code === "string" && Object.hasOwn(ERRORS, code) ? code : "ScriptFailed",
    };
  }
  // Give Node a turn to surface an uncaught throw or unhandled rejection before success.
  await setImmediate();
  send(reply, () => process.exit(0));
});
