import { rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import { probeEndpoint } from "./daemon-client.js";
import type { DaemonDescriptor } from "./daemon-protocol.js";
import {
  CorruptServerState,
  readDaemonState,
  removeDaemonState,
  runtimeDirectory,
  serverLockStaleMs,
} from "./daemon-state.js";
import { serverProcessGone } from "./server-process.js";

// Every new owner and force-stop cleanup uses this lock while inspecting or replacing the
// ownership lock. This prevents two recoveries from removing a replacement server's lock.
async function withRecoveryLock<T>(runtime: string, run: () => Promise<T>) {
  const release = await lockfile.lock(dirname(runtime), {
    lockfilePath: `${runtime}.recovery.lock`,
    stale: serverLockStaleMs,
    retries: { retries: 120, minTimeout: 25, maxTimeout: 25, factor: 1 },
  });
  try {
    return await run();
  } finally {
    await release();
  }
}
async function discardOwner(directory: string, runtime: string, owner: DaemonDescriptor) {
  await removeDaemonState(directory, owner.instance);
  await rmdir(`${runtime}.lock`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function releaseForcedOwner(directory: string, owner: DaemonDescriptor) {
  const runtime = await runtimeDirectory(directory);
  await withRecoveryLock(runtime, async () => {
    const current = await readDaemonState(directory);
    if (current?.instance === owner.instance && !(await probeEndpoint(current.endpoint)))
      await discardOwner(directory, runtime, current);
  });
}

export async function acquireServerOwnership(
  directory: string,
  runtime: string,
  onCompromised: () => void
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withRecoveryLock(runtime, async () => {
        const owner = await readDaemonState(directory).catch((error) => {
          if (!(error instanceof CorruptServerState)) throw error;
          return undefined;
        });
        if (owner) {
          if (await probeEndpoint(owner.endpoint))
            throw new Error("A server is already listening.");
          if (await serverProcessGone(owner.pid)) await discardOwner(directory, runtime, owner);
        }
        const release = await lockfile.lock(runtime, {
          stale: serverLockStaleMs,
          update: 1500,
          onCompromised,
        });
        try {
          // A retained descriptor can also reference an unrelated process whose PID was reused.
          // Remove it before other starters can mistake it for the new lock's owner.
          if (owner) await removeDaemonState(directory, owner.instance);
          return release;
        } catch (error) {
          await release();
          throw error;
        }
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || attempt >= 120) throw error;
      await delay(100);
    }
  }
}
