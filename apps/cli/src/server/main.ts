import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, lstatSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { RunnelError } from "../protocol.ts";
import { checkFile, privateDirectory } from "../shared/files.ts";
import { build, readRecord, runtime, socketPath } from "../shared/runtime.ts";

process.umask(0o077);
const paths = runtime();
function report(error: unknown, startup = false) {
  try {
    const info = lstatSync(paths.log, { throwIfNoEntry: false });
    if (info) {
      checkFile(info);
      if (info.size > 60000) rmSync(paths.log);
    }
    // Even exception messages and function names can contain input. Keep only frame locations.
    const name =
      error instanceof RunnelError
        ? error.code
        : error instanceof Error
          ? error.constructor.name
          : "Error";
    const code = (error as NodeJS.ErrnoException)?.code;
    const frames =
      error instanceof Error
        ? error.stack?.match(/(?:[\w-]+\.[jt]s|node:[\w/-]+):\d+:\d+(?=\)?$)/gm)?.slice(0, 8)
        : [];
    const title = [
      startup ? "startup" : "defect",
      /^[A-Za-z]{1,40}$/.test(name) ? name : "Error",
      code && /^[A-Z0-9_]{1,50}$/.test(code) ? code : "",
    ]
      .join(" ")
      .trim();
    appendFileSync(paths.log, `${title}\n${frames?.join("\n").slice(0, 2000) ?? ""}\n`, {
      mode: 0o600,
    });
  } catch {}
}

async function own(lock: DatabaseSync) {
  const deadline = Date.now() + 15000;
  do {
    try {
      lock.exec("BEGIN EXCLUSIVE");
      return true;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5) throw error;
    }
    const state = readRecord(paths);
    if (
      state &&
      (await new Promise<boolean>((resolve) => {
        const socket = createConnection(state.endpoint);
        socket.setTimeout(500, () => socket.destroy());
        socket.once("connect", () => {
          resolve(true);
          socket.destroy();
        });
        socket.once("error", () => resolve(false));
        socket.once("close", () => resolve(false));
      }))
    )
      return false;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error();
}

try {
  privateDirectory(paths.dir);
  const file = join(paths.dir, "lock");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info) checkFile(info);
  const lock = new DatabaseSync(file);
  if (await own(lock)) {
    // Only the winner pays for loading Effect and the operation registry.
    const { serve } = await import("./socket.ts");
    const instance = randomUUID();
    await serve(
      paths,
      {
        instance,
        pid: process.pid,
        endpoint: socketPath(paths.dir, instance),
        token: randomBytes(32).toString("hex"),
        build,
      },
      report
    );
  }
  lock.close();
  process.exit(0);
} catch (error) {
  report(error, true);
  process.exit(1);
}
