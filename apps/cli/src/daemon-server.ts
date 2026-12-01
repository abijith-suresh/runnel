import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, lstat, rm, rmdir } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import * as Effect from "effect/Effect";
import lockfile from "proper-lockfile";
import { readCatalog } from "./catalog.js";
import { probeEndpoint } from "./daemon-client.js";
import { readFrame } from "./daemon-frame.js";
import { type DaemonDescriptor, type DaemonResponse, decodeCommand } from "./daemon-protocol.js";
import {
  CorruptServerState,
  packageVersion,
  privateDirectory,
  readDaemonState,
  removeDaemonState,
  runtimeDirectory,
  serverLockStaleMs,
  socketPath,
  writeDaemonState,
} from "./daemon-state.js";
import { createOperationHistory } from "./history.js";
import { createServerOperations } from "./server-operations.js";
import type { startManager } from "./ui-server.js";
import { bounded, failure } from "./worker-protocol.js";
import { createWorkerSupervisor } from "./worker-supervisor.js";

export async function startDaemon(
  directory: string,
  options: {
    workerEntrypoint?: URL;
    openOperations?: Parameters<typeof createServerOperations>[1];
    instance?: string;
    scriptEntrypoint?: URL;
  } = {}
) {
  const runtime = await runtimeDirectory(directory, true);
  const instance = options.instance ?? randomUUID();
  const descriptor: DaemonDescriptor = {
    protocol: 2,
    instance,
    endpoint: socketPath(runtime, instance),
    token: randomBytes(32).toString("hex"),
    pid: process.pid,
    version: packageVersion(),
  };
  let stop: ((afterWorker?: () => void) => Promise<void>) | undefined;
  let compromised = false;
  const release = await lockfile.lock(runtime, {
    stale: serverLockStaleMs,
    update: 1500,
    retries: { retries: 120, minTimeout: 100, maxTimeout: 100, factor: 1 },
    onCompromised: () => {
      compromised = true;
      void stop?.();
    },
  });
  const worker = options.workerEntrypoint
    ? createWorkerSupervisor(directory, { entrypoint: options.workerEntrypoint })
    : createServerOperations(directory, options.openOperations, options.scriptEntrypoint);
  let manager: Awaited<ReturnType<typeof startManager>> | undefined;
  let openingManager: ReturnType<typeof startManager> | undefined;
  let poolReset: Promise<unknown> | undefined;
  const history = createOperationHistory(directory, worker);
  const sockets = new Set<Socket>();
  let idle: NodeJS.Timeout | undefined;
  let poolIdle: NodeJS.Timeout | undefined;
  let closing: Promise<void> | undefined;
  let inFlight = 0;
  let closed!: () => void;
  const completion = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const server = createServer((socket) => {
    if (closing || sockets.size >= 64) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(2000, () => socket.destroy());
    const respond = (response: DaemonResponse) => {
      if (socket.destroyed) return;
      try {
        bounded(response);
        socket.end(`${JSON.stringify(response)}\n`);
      } catch {
        socket.destroy();
      }
    };
    void readFrame(socket)
      .then(async (input) => {
        let command: ReturnType<typeof decodeCommand>;
        try {
          command = decodeCommand(input);
        } catch {
          respond(failure("RequestInvalid", "The server request is invalid."));
          return;
        }
        if (
          !timingSafeEqual(Buffer.from(command.token, "hex"), Buffer.from(descriptor.token, "hex"))
        ) {
          respond(
            failure("DaemonAuthenticationFailed", "Cannot authenticate with the Runnel server.")
          );
          return;
        }
        socket.setTimeout(0);
        if (closing) {
          respond(failure("DaemonStopping", "The Runnel server is stopping."));
          return;
        }
        if (command.action === "status") {
          // The stable, authenticated handshake also works with the older status dialect.
          respond(status());
        } else if (command.action === "stop") {
          void stop?.(() => respond({ ok: true, data: { stopped: true } }));
        } else {
          inFlight++;
          if (idle) clearTimeout(idle);
          if (poolIdle) clearTimeout(poolIdle);
          try {
            await poolReset;
            if (command.action === "reset") {
              await worker.reset();
              respond({ ok: true, data: { reset: true } });
            } else if (command.action === "ui") {
              respond({ ok: true, data: { url: await pairingUrl() } });
            } else if (command.action === "execute") {
              const controller = new AbortController();
              const disconnected = () => controller.abort();
              if (
                typeof command.request === "object" &&
                command.request !== null &&
                "operation" in command.request &&
                ["run", "inspect", "inspectConnection"].includes(String(command.request.operation))
              )
                socket.once("close", disconnected);
              if (socket.destroyed) controller.abort();
              try {
                const { result, historyFailed } = await history.execute(
                  command.request,
                  controller.signal
                );
                socket.off("close", disconnected);
                respond(historyFailed ? { ...result, warning: "HistoryUnavailable" } : result);
              } finally {
                socket.off("close", disconnected);
              }
            }
          } finally {
            inFlight--;
            lastActivity = Date.now();
            armIdle();
            armPoolIdle();
          }
        }
      })
      .catch(() => socket.destroy());
  });
  let bound = false;
  const stopListening = () =>
    new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
  stop = (afterWorker) => {
    if (closing) return closing;
    if (idle) clearTimeout(idle);
    if (poolIdle) clearTimeout(poolIdle);
    closing = (async () => {
      // Stop accepting first; pending operation failures can still reach attached clients.
      const listening = stopListening();
      try {
        await Promise.allSettled([worker.stop(), openingManager?.then((ui) => ui.stop())]);
        await history.flush();
        afterWorker?.();
        // Start the socket drain deadline after worker close/history, so slow cleanup cannot
        // discard completed operation responses or the authenticated stop acknowledgement.
        const force = setTimeout(() => {
          for (const socket of sockets) socket.destroy();
        }, 1500);
        void listening.then(() => clearTimeout(force));
        await listening;
      } finally {
        await removeDaemonState(directory, instance).catch(() => undefined);
        // A /tmp fallback socket lives outside the runtime directory; remove it and its
        // now-empty private directory so normal exits leave nothing behind.
        if (bound && process.platform !== "win32" && dirname(descriptor.endpoint) !== runtime) {
          await rm(descriptor.endpoint, { force: true }).catch(() => undefined);
          await rmdir(dirname(descriptor.endpoint)).catch(() => undefined);
        }
        await release().catch(() => undefined);
        closed();
      }
    })();
    return closing;
  };
  let idleTimeoutMs = 1800000;
  let poolIdleTimeoutMs = 300000;
  let lastActivity = Date.now();
  const armIdle = () => {
    if (idle) clearTimeout(idle);
    if (closing || inFlight !== 0 || idleTimeoutMs === 0) return;
    const remaining =
      Math.max(lastActivity, manager?.activeUntil() ?? 0) + idleTimeoutMs - Date.now();
    idle = setTimeout(
      () => {
        if (manager?.hasRequests()) {
          idle = setTimeout(armIdle, 100);
        } else if (remaining > 2147483647) {
          armIdle();
        } else {
          void stop?.();
        }
      },
      Math.max(1, Math.min(remaining, 2147483647))
    );
  };
  const armPoolIdle = () => {
    if (poolIdle) clearTimeout(poolIdle);
    if (closing || inFlight !== 0 || poolIdleTimeoutMs === 0) return;
    poolIdle = setTimeout(() => {
      poolReset = worker.reset().finally(() => {
        poolReset = undefined;
      });
    }, poolIdleTimeoutMs);
  };
  const status = (): DaemonResponse => {
    const { pid, ...activity } = worker.status();
    return {
      ok: true,
      data: {
        running: true,
        pid: process.pid,
        version: descriptor.version,
        protocol: descriptor.protocol,
        worker: { ...activity, ...(pid === undefined ? {} : { pid }) },
      },
    };
  };
  const pairingUrl = async () => {
    openingManager ??= import("./ui-server.js")
      .then(({ startManager }) =>
        startManager(directory, {
          status: async () => status(),
          onActivity: () => {
            lastActivity = Date.now();
            armIdle();
          },
          closePools: async () => {
            await worker.reset();
            return { ok: true, data: { stopped: true } };
          },
          execute: async (_directory, request, signal) => {
            inFlight++;
            if (poolIdle) clearTimeout(poolIdle);
            try {
              await poolReset;
              return (await history.execute(request, signal)).result;
            } finally {
              inFlight--;
              lastActivity = Date.now();
              armIdle();
              armPoolIdle();
            }
          },
        })
      )
      .then(
        (ui) => {
          manager = ui;
          void ui.closed.then(() => {
            manager = undefined;
            openingManager = undefined;
            armIdle();
          });
          return ui;
        },
        (error) => {
          openingManager = undefined;
          throw error;
        }
      );
    return (await openingManager).pairingUrl();
  };
  server.on("error", () => void stop?.());
  try {
    const previous = await readDaemonState(directory).catch((error) => {
      if (!(error instanceof CorruptServerState)) throw error;
      return undefined;
    });
    if (await probeEndpoint(previous?.endpoint ?? descriptor.endpoint))
      throw new Error("A Runnel server already owns the endpoint.");
    // Under the ownership lock, remove the retired descriptor before publishing the new one.
    // Windows can reject renaming over an existing file during a concurrent read.
    if (previous) await removeDaemonState(directory, previous.instance);
    const catalog = await Effect.runPromise(readCatalog(directory));
    idleTimeoutMs = catalog.settings.idleTimeoutMs;
    poolIdleTimeoutMs = catalog.settings.poolIdleTimeoutMs ?? 300000;
    if (process.platform !== "win32") {
      await privateDirectory(dirname(descriptor.endpoint));
      try {
        const info = await lstat(descriptor.endpoint);
        if (!info.isSocket() || (process.getuid && info.uid !== process.getuid()))
          throw new Error("Invalid socket destination");
        await rm(descriptor.endpoint);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ path: descriptor.endpoint, readableAll: false, writableAll: false }, () => {
        bound = true;
        server.off("error", reject);
        resolve();
      });
    });
    if (process.platform !== "win32") await chmod(descriptor.endpoint, 0o600);
    if (compromised) throw new Error("Daemon ownership lock was lost.");
    await writeDaemonState(runtime, descriptor);
    armIdle();
    const shutdown = stop;
    return { descriptor, stop: () => shutdown(), closed: completion };
  } catch (error) {
    await stop();
    throw error;
  }
}
