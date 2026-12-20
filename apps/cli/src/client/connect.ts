import type { ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Data,
  ERRORS,
  LIMITS,
  type OperationName,
  type Reply,
  RunnelError,
  type ServerRecord,
} from "../protocol.ts";
import { readText } from "../shared/files.ts";
import { readFrame } from "../shared/frame.ts";
import { build, readRecord, runtime, serverFile } from "../shared/runtime.ts";

async function start(home: string) {
  const { spawn } = await import("node:child_process");
  const env: NodeJS.ProcessEnv = { RUNNEL_HOME: home };
  const allowed = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "DBUS_SESSION_BUS_ADDRESS",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "WINDIR",
    "SYSTEMDRIVE",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
    "USERNAME",
    "USERDOMAIN",
    "HOMEDRIVE",
    "HOMEPATH",
    "PATHEXT",
    "COMSPEC",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "XDG_RUNTIME_DIR",
    "XDG_DATA_DIRS",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CURRENT_DESKTOP",
  ]);
  for (const [key, value] of Object.entries(process.env))
    if (allowed.has(key.toUpperCase())) env[key] = value;
  const child = spawn(
    process.execPath,
    ["--optimize-for-size", "--max-semi-space-size=1", "--jitless", serverFile],
    {
      env,
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    }
  );
  child.once("error", () => {});
  child.unref();
  return child;
}

async function exchange(state: ServerRecord, operation: OperationName, input: unknown) {
  const frame = JSON.stringify({ token: state.token, operation, input });
  if (Buffer.byteLength(frame) > LIMITS.messageBytes) throw new RunnelError("InputTooLarge");
  const socket = createConnection(state.endpoint);
  let sent = false;
  socket.setTimeout(2000, () => socket.destroy());
  socket.once("connect", () => {
    socket.setTimeout(
      operation === "server stop" ? 12000 : operation === "server status" ? 2000 : 0
    );
    sent = true;
    socket.write(`${frame}\n`);
  });
  try {
    return await readFrame<Reply<unknown>>(socket);
  } catch {
    // A write may already have happened, even if no reply bytes came back.
    if (sent) throw new RunnelError("OutcomeUnknown");
    return undefined;
  } finally {
    socket.destroy();
  }
}

export async function call<K extends OperationName>(
  operation: K,
  input: unknown
): Promise<Reply<Data<K>>>;
export async function call(operation: OperationName, input: unknown): Promise<Reply<unknown>> {
  const paths = runtime();
  const control = operation === "server status" || operation === "server stop";
  const deadline = Date.now() + 15000;
  let child: ChildProcess | undefined;
  let busy: Reply<unknown> | undefined;
  do {
    const record = readRecord(paths);
    if (record) {
      const upgrade = !control && record.build !== build;
      // Losing the upgrade stop reply is safe. The user's request has not been sent.
      const reply = upgrade
        ? await exchange(record, "server stop", { whenIdle: true }).catch(() => undefined)
        : await exchange(record, operation, input);
      if (
        reply &&
        !upgrade &&
        (reply.ok || (reply.error.code !== "Unauthorized" && reply.error.code !== "ServerStopping"))
      )
        return reply;
      busy = upgrade && !reply?.ok && reply?.error.code === "Busy" ? reply : undefined;
      if (reply) {
        await delay(25);
        continue;
      }
    }
    if (control) return { ok: true, data: { running: false } };
    if (child?.exitCode || child?.signalCode) break;
    if (!child || child.exitCode === 0) child = await start(paths.home);
    await delay(20);
  } while (Date.now() < deadline);
  if (busy) return busy;
  let message: string = ERRORS.ServerUnavailable;
  try {
    const detail = readText(paths.log, 65536)
      .match(/^startup [A-Za-z]+(?: [A-Z0-9_]+)?$/gm)
      ?.at(-1);
    if (detail) message += ` (${detail})`;
  } catch {}
  throw new RunnelError("ServerUnavailable", message);
}
