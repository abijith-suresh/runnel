import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RunnelError, type ServerRecord } from "../protocol.ts";
import { missing, privateMode, readText } from "./files.ts";

declare const RUNNEL_VERSION: string;
export const version = typeof RUNNEL_VERSION === "string" ? RUNNEL_VERSION : "dev";
export const serverFile = fileURLToPath(
  new URL(version === "dev" ? "../server/main.ts" : "./server.js", import.meta.url)
);

export function runtime() {
  const { RUNNEL_HOME, APPDATA, XDG_CONFIG_HOME } = process.env;
  const base =
    process.platform === "win32"
      ? (APPDATA ?? join(homedir(), "AppData", "Roaming"))
      : (XDG_CONFIG_HOME ?? join(homedir(), ".config"));
  let home = RUNNEL_HOME ?? join(base, "runnel");
  if (!isAbsolute(home))
    throw new RunnelError("CatalogUnavailable", "Runnel configuration paths must be absolute.");
  try {
    home = realpathSync.native(home);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const dir = join(home, "server");
  const { size, mtimeMs } = statSync(serverFile);
  return {
    home,
    dir,
    record: join(dir, "server.json"),
    log: join(dir, "server.log"),
    build: `${version}-${size}-${mtimeMs}`,
  };
}
export type Runtime = ReturnType<typeof runtime>;

export function socketPath(dir: string, instance: string) {
  if (process.platform === "win32") return `\\\\.\\pipe\\runnel-${instance}`;
  const path = join(dir, "socket");
  if (Buffer.byteLength(path) < 100) return path;
  // All callers must agree even when their TMPDIR differs.
  const hash = process.getBuiltinModule("node:crypto").hash("sha256", dir).slice(0, 20);
  return `/tmp/runnel-${process.getuid?.()}-${hash}/socket`;
}

export function readRecord({ dir, record }: Runtime): ServerRecord | undefined {
  try {
    const info = lstatSync(dir);
    if (!info.isDirectory() || !privateMode(info)) throw new RunnelError("ServerUnavailable");
    const state: ServerRecord = JSON.parse(readText(record, 4096));
    if (
      !state ||
      !/^[a-f0-9-]{36}$/.test(state.instance) ||
      state.endpoint !== socketPath(dir, state.instance) ||
      !/^[a-f0-9]{64}$/.test(state.token)
    )
      return;
    if (process.platform !== "win32") {
      const socket = lstatSync(state.endpoint);
      if (!socket.isSocket() || !privateMode(socket)) return;
    }
    return state;
  } catch (error) {
    if (
      missing(error) ||
      error instanceof SyntaxError ||
      (error instanceof RunnelError && error.code === "InputTooLarge")
    )
      return;
    throw new RunnelError("ServerUnavailable");
  }
}
