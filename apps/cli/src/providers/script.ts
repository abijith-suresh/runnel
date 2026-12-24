import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { types } from "node:util";
import { Worker } from "node:worker_threads";
import { ERRORS, providerInfo, RunnelError, type Target } from "../protocol.ts";
import { readCredential } from "../server/credentials.ts";
import type { FromScript, ScriptTarget, ToScript } from "../server/scripts.ts";
import { providers } from "./index.ts";
import type { ScriptProvider } from "./provider.ts";

if (!process.send) throw new RunnelError("ScriptFailed");
const send = process.send.bind(process);
delete process.send;
/** For the providers. What they do when it aborts is none of the script's business. */
const controller = new AbortController();
/** For the script, which can read the listeners of its own signal. None of them is Runnel's. */
const visible = new AbortController();
function end() {
  controller.abort();
  visible.abort();
}
const pending = new Map<number, PromiseWithResolvers<ScriptTarget>>();
/** The script's own provider comes first. The others load when `connect` reaches for one. */
const loaded = new Map<string, ScriptProvider>();
let nextId = 0;

async function run({ input, deadline }: Extract<ToScript, { type: "run" }>) {
  const { path, args, format, target } = input;
  const { signal } = controller;
  const clients = new Map<string, Promise<ReturnType<ScriptProvider["open"]>>>();
  function active() {
    if (signal.aborted) throw new RunnelError("ScriptEnded");
    if (deadline !== null && Date.now() >= deadline) throw new RunnelError("ScriptTimedOut");
  }
  async function load(id: string) {
    const info = providerInfo(id);
    if (!info) throw new RunnelError("ProviderUnsupported");
    const start = await providers[info.id].script();
    const provider = loaded.get(id) ?? start({ active, deadline, signal });
    loaded.set(id, provider);
    return provider;
  }
  async function open(provider: ScriptProvider, { provider: name, secretRef }: ScriptTarget) {
    const uri = await readCredential(secretRef);
    active();
    return provider.open(uri, (id, ended = false) =>
      send({ type: "session", provider: name, secretRef, id, ended } satisfies FromScript)
    );
  }
  async function database(target: ScriptTarget) {
    active();
    const provider = await load(target.provider);
    try {
      const client = clients.get(target.secretRef) ?? open(provider, target);
      clients.set(target.secretRef, client);
      const handle = await client;
      active();
      return await handle(target.db);
    } catch (error) {
      // A driver's own error can hold the connection string, and the script sees what this throws.
      throw error instanceof RunnelError ? error : new RunnelError("ConnectionInvalid");
    }
  }
  if (!isAbsolute(path) || !/\.(?:mjs|js)$/.test(path)) throw new RunnelError("ScriptUnavailable");
  active();
  let entry: string;
  try {
    entry = await realpath(path);
    // Importing a FIFO could block this process indefinitely.
    if (!(await stat(entry)).isFile()) throw new RunnelError("ScriptUnavailable");
  } catch {
    throw new RunnelError("ScriptUnavailable");
  }
  const { context, encode } = await load(target.provider);
  const db = await database(target);
  const script = await import(pathToFileURL(entry).href).catch(() => {
    throw new RunnelError("ScriptInvalid");
  });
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
    send({ type: "connect", id, target } satisfies FromScript);
    return database(await request.promise);
  }

  active();
  const returned: unknown = script.default({
    ...context,
    db,
    args,
    signal: visible.signal,
    connect,
  });
  const value = types.isPromise(returned) ? await returned : returned;
  active();
  end();
  return encode(value, format);
}

process.once("disconnect", () => process.exit(1));
// A script that blocks this thread cannot see the disconnect, so a killed server would leave it
// running forever. A second thread can still notice that the server is gone.
new Worker(
  `const { kill, pid } = process;
  setInterval(() => { try { kill(${Number(process.argv[2])}, 0) } catch { kill(pid, "SIGKILL") } }, 1000);`,
  { eval: true }
).unref();
process.on("message", async (message: ToScript) => {
  if (message.type === "stop") return end();
  if (message.type !== "run") {
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.type === "resolved") request?.resolve(message.target);
    else request?.reject(new RunnelError(message.code));
    return;
  }

  let reply: FromScript;
  try {
    const value = await run(message);
    reply =
      providerInfo(message.input.target.provider)?.kind === "sql"
        ? { type: "result", value: JSON.stringify(value), exact: true }
        : { type: "result", value };
  } catch (error) {
    end();
    let known = error instanceof RunnelError ? error : undefined;
    for (const provider of loaded.values()) known ??= provider.failure(error);
    const code = known?.code;
    reply = {
      type: "error",
      code: typeof code === "string" && Object.hasOwn(ERRORS, code) ? code : "ScriptFailed",
    };
  }
  // Give Node a turn to surface an uncaught throw or unhandled rejection before success.
  await setImmediate();
  send(reply, () => process.exit(0));
});
