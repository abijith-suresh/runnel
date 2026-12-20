import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  type Stats,
} from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { LIMITS, RunnelError } from "../protocol.ts";

export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
export const privateMode = (info: Stats) =>
  !process.getuid || (info.uid === process.getuid() && !(info.mode & 0o077));
export const noFollow =
  process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK;

export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()))
    throw new RunnelError("ServerUnavailable");
  if (process.getuid && (info.mode & 0o777) !== 0o700) chmodSync(path, 0o700);
}

export function checkFile(info: Stats) {
  if (!info.isFile() || !privateMode(info) || info.nlink > 1)
    throw new RunnelError("CatalogUnavailable");
}

// A FIFO must not block a caller, and a growing file must not evade the byte limit.
export function readText(
  path: string,
  limit: number = LIMITS.messageBytes,
  kind: "private" | "catalog" | "input" = "private"
) {
  const fd = openSync(
    path,
    constants.O_RDONLY | (kind === "input" ? constants.O_NONBLOCK : noFollow)
  );
  try {
    const info = fstatSync(fd);
    if (kind === "private") checkFile(info);
    if (!info.isFile()) throw new RunnelError("InputUnavailable");
    if (info.size > limit) throw new RunnelError("InputTooLarge");
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(fd, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    if (length > info.size) throw new RunnelError("InputTooLarge");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    closeSync(fd);
  }
}

// A Windows reader may briefly prevent a swap or removal.
export async function retryWindows(action: () => Promise<void>) {
  for (let i = 1; ; i++) {
    try {
      return await action();
    } catch (error) {
      if (
        process.platform !== "win32" ||
        i > 10 ||
        !["EBUSY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
      )
        throw error;
      await delay(25 * i);
    }
  }
}

export async function replace(path: string, text: string) {
  const tmp = `${path}.${crypto.randomUUID()}.tmp`;
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    await retryWindows(() => rename(tmp, path));
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}
