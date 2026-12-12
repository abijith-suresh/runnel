import { createHash } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { chmod, lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type DaemonDescriptor, decodeDescriptor } from "./daemon-protocol.js";

export const daemonStateError = () => ({
  code: "DaemonStateInvalid",
  message:
    "Runnel daemon metadata or permissions are invalid. Check the private runtime directory.",
});
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
export function packageVersion(): string {
  try {
    const manifest: { version?: unknown } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8")
    );
    if (typeof manifest.version !== "string" || !manifest.version) throw new Error();
    return manifest.version;
  } catch {
    throw daemonStateError();
  }
}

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
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    )
      throw daemonStateError();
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
    if (missing(error)) return false;
    throw error;
  }
}

export class CorruptServerState extends Error {}

export async function readDaemonState(directory: string): Promise<DaemonDescriptor | undefined> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const runtime = await runtimeDirectory(directory);
    const flags =
      process.platform === "win32"
        ? constants.O_RDONLY
        : constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
    file = await open(join(runtime, "daemon.json"), flags);
    const info = await file.stat();
    if (
      !info.isFile() ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    )
      throw daemonStateError();
    if (info.size > 4096) throw new CorruptServerState();
    const bytes = Buffer.alloc(4097);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 4096) throw new CorruptServerState();
    let descriptor: DaemonDescriptor;
    try {
      descriptor = decodeDescriptor(JSON.parse(bytes.toString("utf8", 0, bytesRead)) as unknown);
    } catch {
      throw new CorruptServerState();
    }
    if (descriptor.endpoint !== socketPath(runtime, descriptor.instance)) {
      // Protocol 1 could put its private fallback below a different caller's TMPDIR.
      const parent = dirname(descriptor.endpoint);
      if (
        process.platform === "win32" ||
        descriptor.protocol !== 1 ||
        !isAbsolute(descriptor.endpoint) ||
        Buffer.byteLength(descriptor.endpoint) >= 100 ||
        basename(parent) !== fallbackName(runtime) ||
        basename(descriptor.endpoint) !== "socket"
      )
        throw new CorruptServerState();
      const endpointDirectory = await lstat(parent);
      if (
        !endpointDirectory.isDirectory() ||
        (process.getuid &&
          (endpointDirectory.uid !== process.getuid() || (endpointDirectory.mode & 0o077) !== 0))
      )
        throw daemonStateError();
    }
    return descriptor;
  } catch (error) {
    if (missing(error)) return undefined;
    if (error instanceof CorruptServerState) throw error;
    throw daemonStateError();
  } finally {
    await file?.close();
  }
}
/** Windows readers can briefly hold handles that prevent replacing or removing a file. */
export async function retryWindowsFileOperation(
  operation: () => Promise<void>,
  platform: NodeJS.Platform = process.platform
) {
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return;
    } catch (error) {
      if (
        platform !== "win32" ||
        attempt >= 10 ||
        !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")
      )
        throw error;
      await delay(25 * (attempt + 1));
    }
  }
}

export async function writeDaemonState(
  runtime: string,
  descriptor: DaemonDescriptor
): Promise<void> {
  const destination = join(runtime, "daemon.json");
  try {
    const info = await lstat(destination);
    if (!info.isFile() || info.isSymbolicLink()) throw daemonStateError();
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const temporary = join(runtime, `.daemon-${descriptor.instance}.tmp`);
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(descriptor));
      await file.sync();
    } finally {
      await file.close();
    }
    await retryWindowsFileOperation(() => rename(temporary, destination));
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
export async function removeDaemonState(directory: string, instance: string): Promise<void> {
  const descriptor = await readDaemonState(directory);
  if (descriptor?.instance !== instance) return;
  const path = join(await runtimeDirectory(directory), "daemon.json");
  await retryWindowsFileOperation(() => rm(path, { force: true }));
}
