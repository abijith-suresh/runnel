import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Owned by the current user with no group or other permissions. Always true on Windows. */
export const ownerOnly = (info: Stats): boolean =>
  !process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0);

export const isMissing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

/** The file is not a regular file, fails the caller's check, or is larger than the limit. */
export class UnreadableFile extends Error {
  readonly reason: "unsafe" | "too-large";
  constructor(reason: "unsafe" | "too-large") {
    super(reason);
    this.reason = reason;
  }
}

/**
 * Reads a regular file of at most `limit` bytes. Opening never blocks on a FIFO, and the read
 * stops one byte past the limit, so a file that grows after `stat` still cannot exhaust memory.
 * Open errors such as ENOENT propagate unchanged.
 */
export async function readBoundedFile(
  path: string,
  limit: number,
  options: { noFollow?: boolean; accept?: (info: Stats) => boolean; signal?: AbortSignal } = {}
): Promise<Buffer> {
  const flags =
    process.platform === "win32"
      ? constants.O_RDONLY
      : constants.O_RDONLY | constants.O_NONBLOCK | (options.noFollow ? constants.O_NOFOLLOW : 0);
  const file = await open(path, flags);
  try {
    const info = await file.stat();
    if (!info.isFile() || (options.accept && !options.accept(info)))
      throw new UnreadableFile("unsafe");
    if (info.size > limit) throw new UnreadableFile("too-large");
    const buffer = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > limit) throw new UnreadableFile("too-large");
    return buffer.subarray(0, length);
  } finally {
    await file.close();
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

/**
 * Replaces `destination` with a private (0600) file holding `contents`, through a synced temporary
 * file and a rename, so readers see either the old or the new contents. `beforeRename` runs inside
 * each rename attempt and may throw to abandon the write.
 */
export async function writeFileAtomic(
  destination: string,
  contents: string,
  beforeRename?: () => void
): Promise<void> {
  const temporary = join(dirname(destination), `.${basename(destination)}-${randomUUID()}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await retryWindowsFileOperation(async () => {
      beforeRename?.();
      await rename(temporary, destination);
    });
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
