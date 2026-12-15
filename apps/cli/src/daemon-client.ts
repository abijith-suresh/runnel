import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import * as Result from "effect/Result";
import { catalogSnapshot } from "./catalog.js";
import { readFrame } from "./daemon-frame.js";
import {
  type DaemonDescriptor,
  type DaemonResponse,
  decodeDaemonResponse,
} from "./daemon-protocol.js";
import {
  CorruptServerState,
  daemonStateError,
  readDaemonState,
  serverLockHeld,
} from "./daemon-state.js";
import { packageVersion } from "./paths.js";
import {
  forceServer,
  instanceArgument,
  serverEnvironment,
  serverExecArgv,
} from "./server-process.js";
import { bounded, decodeOperation, failure } from "./worker-protocol.js";

class BeforeSend extends Error {}
const cancelled = () =>
  failure(
    "OperationCancelled",
    "The attached operation was cancelled and was not retried. Database writes may already have occurred."
  );

type Command =
  | { action: "status" | "reset" | "stop" | "ui" }
  | { action: "execute"; request: unknown };

async function validateEndpoint(endpoint: string) {
  if (process.platform !== "win32") {
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(endpoint);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new BeforeSend();
      throw daemonStateError();
    }
    if (
      !info.isSocket() ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    )
      throw daemonStateError();
  }
}

export async function probeEndpoint(endpoint: string): Promise<boolean> {
  try {
    await validateEndpoint(endpoint);
  } catch (error) {
    if (error instanceof BeforeSend) return false;
    throw error;
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    socket.setTimeout(1000, () => {
      socket.destroy();
      reject(daemonStateError());
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (["ENOENT", "ECONNREFUSED"].includes(error.code ?? "")) resolve(false);
      else reject(error);
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
  });
}

async function exchange(
  descriptor: DaemonDescriptor,
  command: Command,
  signal?: AbortSignal
): Promise<unknown> {
  if (signal?.aborted) throw new BeforeSend();
  await validateEndpoint(descriptor.endpoint);
  const input = { ...command, token: descriptor.token };
  bounded(input);
  if (signal?.aborted) throw new BeforeSend();
  const socket = createConnection(descriptor.endpoint);
  let sent = false;
  let connectError: string | undefined;
  socket.on("error", (error: NodeJS.ErrnoException) => {
    connectError = error.code;
  });
  socket.setTimeout(2000, () => socket.destroy());
  const response = readFrame(socket);
  const abort = () => socket.destroy();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  socket.once("connect", () => {
    if (signal?.aborted) {
      socket.destroy();
      return;
    }
    sent = true;
    // Active operation deadlines belong to the supervisor; queue wait has no response timer.
    socket.setTimeout(command.action === "execute" ? 0 : 5000, () => socket.destroy());
    socket.write(`${JSON.stringify(input)}\n`);
  });
  try {
    return await response;
  } catch (error) {
    if (!sent && (signal?.aborted || ["ENOENT", "ECONNREFUSED"].includes(connectError ?? "")))
      throw new BeforeSend();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    socket.destroy();
  }
}

export async function daemonExchange(
  descriptor: DaemonDescriptor,
  command: Command,
  signal?: AbortSignal
): Promise<DaemonResponse> {
  return decodeDaemonResponse(await exchange(descriptor, command, signal));
}

// Keep the status request and the fields used here stable across IPC versions.
function hello(input: unknown, descriptor: DaemonDescriptor) {
  if (
    typeof input !== "object" ||
    input === null ||
    !("ok" in input) ||
    input.ok !== true ||
    !("data" in input) ||
    typeof input.data !== "object" ||
    input.data === null
  )
    throw daemonStateError();
  const data = input.data;
  if (
    !("running" in data) ||
    data.running !== true ||
    !("pid" in data) ||
    data.pid !== descriptor.pid ||
    !("version" in data) ||
    typeof data.version !== "string"
  )
    throw daemonStateError();
  return { version: data.version, protocol: "protocol" in data ? data.protocol : 1 };
}

async function compatible(descriptor: DaemonDescriptor, signal?: AbortSignal) {
  try {
    const peer = hello(await exchange(descriptor, { action: "status" }, signal), descriptor);
    return (
      peer.protocol === 2 &&
      descriptor.protocol === 2 &&
      peer.version === packageVersion() &&
      descriptor.version === peer.version
    );
  } catch (error) {
    if (error instanceof BeforeSend || !(await probeEndpoint(descriptor.endpoint)))
      return undefined;
    throw error;
  }
}

async function readyDaemon(
  directory: string,
  signal?: AbortSignal
): Promise<DaemonDescriptor | DaemonResponse> {
  if (signal?.aborted) return cancelled();
  const current = await readDaemonState(directory).catch(async (error) => {
    if (!(error instanceof CorruptServerState)) throw error;
    // Leave corrupt live metadata alone. Only the instance acquiring the lock can replace it.
    if (await serverLockHeld(directory)) throw error;
    return undefined;
  });
  if (current) {
    const match = await compatible(current, signal);
    if (match === true) return current;
    if (match === false) {
      // Older versions accept the same authenticated stop action. Do not decode their reply.
      try {
        await exchange(current, { action: "stop" }, signal);
      } catch (error) {
        if (signal?.aborted) return cancelled();
        if (
          !(error instanceof BeforeSend) &&
          (await probeEndpoint(current.endpoint)) &&
          !(await forceServer(current))
        )
          throw error;
      }
    }
  }
  if (signal?.aborted) return cancelled();
  const catalog = await catalogSnapshot(directory);
  if (signal?.aborted) return cancelled();
  if (Result.isFailure(catalog)) return { ok: false, error: catalog.failure };

  const instance = randomUUID();
  const child = spawn(
    process.execPath,
    [
      ...serverExecArgv,
      fileURLToPath(new URL("./daemon.js", import.meta.url)),
      instanceArgument(instance),
    ],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: serverEnvironment(directory),
    }
  );
  child.on("error", () => {});
  child.unref();
  let foundServer = false;
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (signal?.aborted) return cancelled();
      const candidate = await readDaemonState(directory).catch((error) => {
        if (!(error instanceof CorruptServerState)) throw error;
        return undefined;
      });
      if (
        candidate &&
        candidate.instance !== current?.instance &&
        (await compatible(candidate, signal))
      ) {
        foundServer = true;
        return candidate;
      }
      await delay(50, undefined, signal ? { signal } : {}).catch(() => undefined);
    }
  } finally {
    // A winning instance may already be serving another CLI even if this caller aborts.
    if (!foundServer && !signal?.aborted) child.kill();
  }
  return failure(
    "DaemonUnavailable",
    "The Runnel server did not start. Check its runtime directory and retry."
  );
}

export async function daemonCommand(
  directory: string,
  action: "status" | "reset" | "stop",
  force = false
): Promise<DaemonResponse> {
  try {
    const descriptor = await readDaemonState(directory);
    const offline = { ok: true as const, data: { running: false as const } };
    if (!descriptor) return offline;
    if (force && action === "stop" && (await forceServer(descriptor))) {
      const { releaseForcedOwner } = await import("./server-ownership.js");
      await releaseForcedOwner(directory, descriptor);
      return { ok: true, data: { stopped: true } };
    }
    try {
      return await daemonExchange(descriptor, { action });
    } catch (error) {
      if (error instanceof BeforeSend) return offline;
      throw error;
    }
  } catch {
    return failure("DaemonUnavailable", "Cannot read or communicate with the Runnel server.");
  }
}

/** Start the server on demand when stopped (the same path normal commands use). */
export async function ensureDaemon(directory: string): Promise<boolean> {
  try {
    const ready = await readyDaemon(directory);
    return !("ok" in ready) || ready.ok === true;
  } catch {
    return false;
  }
}

export async function managerLink(directory: string): Promise<DaemonResponse> {
  try {
    return await submit(directory, { action: "ui" });
  } catch {
    return failure("DaemonUnavailable", "Cannot start or communicate with the Runnel server.");
  }
}

async function submit(
  directory: string,
  command: Command,
  signal?: AbortSignal,
  initial?: DaemonDescriptor
) {
  const ready = initial ?? (await readyDaemon(directory, signal));
  if ("ok" in ready) return ready;
  try {
    return await daemonExchange(ready, command, signal);
  } catch (error) {
    // The idle server can exit between the handshake and the request connection.
    // Retry only when the socket never sent the command.
    if (!(error instanceof BeforeSend) || signal?.aborted) throw error;
    const replacement = await readyDaemon(directory, signal);
    return "ok" in replacement ? replacement : daemonExchange(replacement, command, signal);
  }
}

export async function executeWithDaemon(
  directory: string,
  input: unknown,
  signal?: AbortSignal
): Promise<DaemonResponse> {
  if (signal?.aborted) return cancelled();
  let request: ReturnType<typeof decodeOperation>;
  try {
    request = decodeOperation(JSON.parse(JSON.stringify(decodeOperation(input))) as unknown);
    bounded({ action: "execute", token: "0".repeat(64), request });
  } catch {
    return failure(
      "RequestInvalid",
      "The operation request is invalid or exceeds the IPC size limit."
    );
  }
  try {
    const ready = await readyDaemon(directory, signal);
    if ("ok" in ready) return ready;
    try {
      return await submit(directory, { action: "execute", request }, signal, ready);
    } catch {
      if (signal?.aborted) return cancelled();
      return failure(
        "OperationOutcomeUnknown",
        "The server connection ended without a result. The operation was not retried."
      );
    }
  } catch {
    if (signal?.aborted) return cancelled();
    return failure(
      "DaemonUnavailable",
      "Cannot prepare the Runnel server. Check the catalog and private runtime directory."
    );
  }
}
