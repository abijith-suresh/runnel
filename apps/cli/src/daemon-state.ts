import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { type DaemonDescriptor, decodeDescriptor } from "./daemon-protocol.js";
import {
  isMissing,
  ownerOnly,
  readBoundedFile,
  retryWindowsFileOperation,
  UnreadableFile,
  writeFileAtomic,
} from "./files.js";

export const daemonStateError = () => ({
  code: "DaemonStateInvalid",
  message:
    "Runnel daemon metadata or permissions are invalid. Check the private runtime directory.",
});
export async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (process.getuid && info.uid !== process.getuid())
  )
    throw daemonStateError();
  if (process.platform !== "win32") await chmod(directory, 0o700);
}
export async function runtimeDirectory(directory: string, create = false): Promise<string> {
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  const runtime = join(await realpath(directory), "daemon");
  if (create) await privateDirectory(runtime);
  else {
    const info = await lstat(runtime);
    if (!info.isDirectory() || info.isSymbolicLink() || !ownerOnly(info)) throw daemonStateError();
  }
  return runtime;
}
function fallbackName(runtime: string) {
  const hash = createHash("sha256").update(runtime).digest("hex").slice(0, 20);
  return `runnel-${process.getuid?.() ?? "user"}-${hash}`;
}

export function socketPath(runtime: string, instance: string): string {
  if (process.platform === "win32") return `\\\\.\\pipe\\runnel-${instance}`;
  const direct = join(runtime, "socket");
  if (Buffer.byteLength(direct) < 100) return direct;
  // A fixed private fallback lets callers with different TMPDIR values reach the same server.
  return join("/tmp", fallbackName(runtime), "socket");
}

export const serverLockStaleMs = 5000;

export async function serverLockHeld(directory: string) {
  try {
    const info = await lstat(`${await runtimeDirectory(directory)}.lock`);
    return info.mtimeMs >= Date.now() - serverLockStaleMs;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

export class CorruptServerState extends Error {}

export async function readDaemonState(directory: string): Promise<DaemonDescriptor | undefined> {
  try {
    const runtime = await runtimeDirectory(directory);
    const bytes = await readBoundedFile(join(runtime, "daemon.json"), 4096, {
      noFollow: true,
      accept: ownerOnly,
    });
    let descriptor: DaemonDescriptor;
    try {
      descriptor = decodeDescriptor(JSON.parse(bytes.toString("utf8")) as unknown);
    } catch {
      throw new CorruptServerState();
    }
    if (descriptor.endpoint !== socketPath(runtime, descriptor.instance))
      throw new CorruptServerState();
    return descriptor;
  } catch (error) {
    if (isMissing(error)) return undefined;
    if (
      error instanceof CorruptServerState ||
      (error instanceof UnreadableFile && error.reason === "too-large")
    )
      throw new CorruptServerState();
    throw daemonStateError();
  }
}

export async function writeDaemonState(
  runtime: string,
  descriptor: DaemonDescriptor
): Promise<void> {
  const destination = join(runtime, "daemon.json");
  try {
    if (!(await lstat(destination)).isFile()) throw daemonStateError();
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  await writeFileAtomic(destination, JSON.stringify(descriptor));
}
export async function removeDaemonState(directory: string, instance: string): Promise<void> {
  const descriptor = await readDaemonState(directory);
  if (descriptor?.instance !== instance) return;
  const path = join(await runtimeDirectory(directory), "daemon.json");
  await retryWindowsFileOperation(() => rm(path, { force: true }));
}
