import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { emptyCatalog } from "../dist/catalog.js";
import { daemonCommand, daemonExchange, executeWithDaemon } from "../dist/daemon-client.js";
import { readFrame } from "../dist/daemon-frame.js";
import type { DaemonDescriptor, DaemonResponse } from "../dist/daemon-protocol.js";
import { instanceArgument, serverProcessGone } from "../dist/server-process.js";
import { randomUUID } from "node:crypto";
import { startDaemon } from "../dist/daemon-server.js";
import {
  packageVersion,
  privateDirectory,
  readDaemonState,
  runtimeDirectory,
  socketPath,
  writeDaemonState,
} from "../dist/daemon-state.js";

const workerEntrypoint = new URL("./fixtures/worker.mjs", import.meta.url);
const executable = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
async function fixture(idleTimeoutMs = 300000) {
  const directory = await mkdtemp(join(tmpdir(), "runnel-daemon-"));
  await writeFile(
    join(directory, "catalog.json"),
    JSON.stringify({ ...emptyCatalog(), settings: { idleTimeoutMs, scriptTimeoutMs: 300000 } })
  );
  return { directory, cleanup: () => rm(directory, { recursive: true, force: true }) };
}
function status(result: DaemonResponse) {
  assert(result.ok && "running" in result.data && result.data.running);
  return result.data;
}
function errorCode(result: DaemonResponse) {
  assert(!result.ok);
  return result.error.code;
}
async function run(directory: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(process.execPath, [executable, ...args], {
        env: { ...process.env, ...env, RUNNEL_HOME: directory },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 20000,
        killSignal: "SIGKILL",
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (value: Buffer) => {
        stdout += value.toString();
      });
      child.stderr.on("data", (value: Buffer) => {
        stderr += value.toString();
      });
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stdout, stderr }));
    }
  );
}

function uiOrigin(result: Awaited<ReturnType<typeof run>>) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const link = result.stdout.match(/http:\/\/127\.0\.0\.1:\d+\/#pair=[a-f0-9]{64}/);
  assert(link);
  return new URL(link[0]).origin;
}

test("offline lifecycle commands and missing environment do not start or create a daemon", {
  timeout: 30000,
}, async () => {
  const directory = join(tmpdir(), `runnel-absent-${process.pid}-${Date.now()}`);
  try {
    for (const action of ["status", "reset", "stop"] as const) {
      const result = await run(directory, ["server", action]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { ok: true, data: { running: false } });
    }
    const missing = await run(directory, ["list"]);
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stdout).error.code, "EnvironmentRequired");
    await assert.rejects(stat(directory), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("daemon authenticates private requests, retains a worker, resets and shuts down cleanly", {
  timeout: 30000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const daemon = await startDaemon(directory, { workerEntrypoint });
  try {
    assert.equal(status(await daemonCommand(directory, "status")).worker.state, "idle");
    const denied = await daemonExchange(
      { ...daemon.descriptor, token: "0".repeat(64) },
      { action: "reset" }
    );
    assert.equal(errorCode(denied), "DaemonAuthenticationFailed");
    const first = await executeWithDaemon(directory, { operation: "list", env: "first" });
    assert(first.ok && "collections" in first.data);
    const pid = status(await daemonCommand(directory, "status")).worker.pid;
    await executeWithDaemon(directory, { operation: "list", env: "second" });
    assert.equal(status(await daemonCommand(directory, "status")).worker.pid, pid);
    assert.deepEqual(await daemonCommand(directory, "reset"), { ok: true, data: { reset: true } });
    await executeWithDaemon(directory, { operation: "list", env: "fresh" });
    assert.notEqual(status(await daemonCommand(directory, "status")).worker.pid, pid);
    const metadata = await readFile(join(directory, "daemon", "daemon.json"), "utf8");
    assert(!metadata.includes("synthetic-uri"));
    if (process.platform !== "win32") {
      assert.equal((await stat(join(directory, "daemon"))).mode & 0o777, 0o700);
      assert.equal((await stat(join(directory, "daemon", "daemon.json"))).mode & 0o777, 0o600);
      assert.equal((await stat(daemon.descriptor.endpoint)).mode & 0o777, 0o600);
    }
    assert.deepEqual(await daemonCommand(directory, "stop"), { ok: true, data: { stopped: true } });
    await daemon.closed;
    assert.equal(await readDaemonState(directory), undefined);
  } finally {
    await daemon.stop();
    await cleanup();
  }
});
test("idle shutdown waits for active and queued work and status does not keep it alive", {
  timeout: 8000,
}, async () => {
  const idleTimeout = 500;
  const { directory, cleanup } = await fixture(idleTimeout);
  const active = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const daemon = await startDaemon(directory, {
    openOperations: async () => ({
      async execute() {
        active.resolve();
        await release.promise;
        return { ok: true, data: { databases: [], truncated: false } };
      },
      async close() {},
    }),
  });
  const operation = { action: "execute", request: { operation: "list", env: "slow" } } as const;
  try {
    const first = daemonExchange(daemon.descriptor, operation);
    void first.catch(() => active.resolve());
    await active.promise;
    const second = daemonExchange(daemon.descriptor, operation);
    const pending = Promise.all([first, second]);
    void pending.catch(() => {});
    await delay(idleTimeout + 50);
    const work = status(await daemonCommand(directory, "status")).worker;
    assert(work.active);
    assert.equal(work.queued, 1);
    release.resolve();
    assert((await pending).every((result) => result.ok));
    const polling = setInterval(() => void daemonCommand(directory, "status"), 25);
    try {
      await daemon.closed;
    } finally {
      clearInterval(polling);
    }
    assert.equal(await readDaemonState(directory), undefined);
  } finally {
    release.resolve();
    await daemon.stop();
    await cleanup();
  }
});
test("concurrent UI commands converge on one detached server", { timeout: 30000 }, async () => {
  const { directory, cleanup } = await fixture();
  try {
    const results = await Promise.all(Array.from({ length: 2 }, () => run(directory, ["ui"])));
    const origins = results.map(uiOrigin);
    assert.equal(origins[0], origins[1]);
    const current = status(await daemonCommand(directory, "status"));
    assert(current.pid !== process.pid);
    assert.equal(current.worker.pid, undefined);
    assert.equal(uiOrigin(await run(directory, ["ui"])), origins[0]);
    const repeated = status(await daemonCommand(directory, "status"));
    assert.equal(repeated.pid, current.pid);
    assert.equal(repeated.worker.pid, current.worker.pid);
  } finally {
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});
test("corrupt or insecure metadata is rejected without replacement or startup", {
  timeout: 30000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const daemon = await startDaemon(directory, { workerEntrypoint });
  try {
    const metadata = join(directory, "daemon", "daemon.json");
    const original = await readFile(metadata, "utf8");
    await writeFile(metadata, "synthetic-secret-invalid");
    const result = await executeWithDaemon(directory, { operation: "list", env: "x" });
    assert.equal(errorCode(result), "DaemonUnavailable");
    assert(!JSON.stringify(result).includes("synthetic-secret"));
    assert.equal(await readFile(metadata, "utf8"), "synthetic-secret-invalid");
    await writeFile(metadata, original);
    if (process.platform !== "win32") {
      await chmod(metadata, 0o644);
      await assert.rejects(readDaemonState(directory));
      await chmod(metadata, 0o600);
    }
  } finally {
    await daemon.stop();
    await cleanup();
  }
});
test("long catalog paths use a bounded socket path", { timeout: 30000 }, () => {
  const socket = socketPath(join(tmpdir(), "x".repeat(200), "daemon"), "a".repeat(36));
  if (process.platform !== "win32") assert(Buffer.byteLength(socket) < 100);
  else assert(socket.startsWith("\\\\.\\pipe\\runnel-"));
});
test("a long TMPDIR falls back to a private /tmp socket the daemon can serve", {
  timeout: 30000,
  skip: process.platform === "win32",
}, async () => {
  const original = process.env["TMPDIR"];
  const base = await mkdtemp(join(tmpdir(), "runnel-long-tmp-"));
  const longTemporary = join(base, "t".repeat(120));
  await mkdir(longTemporary);
  process.env["TMPDIR"] = longTemporary;
  const { directory, cleanup } = await fixture();
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    assert(directory.startsWith(longTemporary));
    daemon = await startDaemon(directory, { workerEntrypoint });
    const endpoint = daemon.descriptor.endpoint;
    assert(endpoint.startsWith(`/tmp/runnel-${process.getuid?.()}-`), endpoint);
    assert(Buffer.byteLength(endpoint) < 100);
    assert.equal((await stat(dirname(endpoint))).mode & 0o777, 0o700);
    assert.equal(status(await daemonCommand(directory, "status")).worker.state, "idle");
    assert.deepEqual(await daemonCommand(directory, "stop"), { ok: true, data: { stopped: true } });
    await daemon.closed;
    await assert.rejects(stat(dirname(endpoint)), { code: "ENOENT" });
  } finally {
    if (original === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = original;
    await daemon?.stop();
    if (daemon) await rm(dirname(daemon.descriptor.endpoint), { recursive: true, force: true });
    await cleanup();
    await rm(base, { recursive: true, force: true });
  }
});

test("a lost result reports an unknown outcome and never replays the submitted request", {
  timeout: 30000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const runtime = await runtimeDirectory(directory, true);
  const instance = "a".repeat(36);
  const descriptor = {
    protocol: 2,
    instance,
    endpoint: socketPath(runtime, instance),
    token: "1".repeat(64),
    pid: process.pid,
    version: packageVersion(),
  };
  let executions = 0;
  let environment: unknown;
  const server = createServer((socket) => {
    socket.on("error", () => {});
    void readFrame(socket)
      .then(async (input) => {
        const command = input as { action: string; request?: { env?: string } };
        if (command.action === "status") {
          await delay(30);
          socket.end(
            `${JSON.stringify({ ok: true, data: { running: true, pid: process.pid, version: packageVersion(), protocol: 2, worker: { state: "idle", active: false, queued: 0 } } })}\n`
          );
        } else {
          executions++;
          environment = command.request?.env;
          socket.destroy();
        }
      })
      .catch(() => socket.destroy());
  });
  try {
    if (process.platform !== "win32") await privateDirectory(dirname(descriptor.endpoint));
    await new Promise<void>((resolve) => server.listen(descriptor.endpoint, resolve));
    if (process.platform !== "win32") await chmod(descriptor.endpoint, 0o600);
    await writeDaemonState(runtime, descriptor);
    const request = { operation: "list", env: "original" };
    const pending = executeWithDaemon(directory, request);
    request.env = "mutated";
    const result = await pending;
    assert.equal(errorCode(result), "OperationOutcomeUnknown");
    assert.equal(executions, 1);
    assert.equal(environment, "original");
    assert(!JSON.stringify(result).includes(descriptor.token));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (process.platform !== "win32" && dirname(descriptor.endpoint) !== runtime)
      await rm(dirname(descriptor.endpoint), { recursive: true, force: true });
    await cleanup();
  }
});

test("older and newer protocols are replaced before strict response decoding", {
  timeout: 30000,
}, async () => {
  for (const protocol of [1, 42]) {
    const { directory, cleanup } = await fixture();
    const runtime = await runtimeDirectory(directory, true);
    const instance = randomUUID();
    const descriptor = {
      protocol,
      instance,
      endpoint: socketPath(runtime, instance),
      token: "1".repeat(64),
      pid: process.pid,
      version: protocol === 1 ? "0.0.0-old" : "0.0.42",
    };
    let stopped = false;
    const fake = createServer((socket) => {
      socket.on("error", () => {});
      void readFrame(socket)
        .then((input) => {
          const command = input as { action: string; token: string };
          assert.equal(command.token, descriptor.token);
          if (command.action === "stop") {
            stopped = true;
            fake.close();
            socket.end('{"ok":true,"data":{"stopped":true,"additionalField":true}}\n');
            return;
          }
          assert.equal(command.action, "status");
          socket.end(
            `${JSON.stringify({
              ok: true,
              data: {
                running: true,
                pid: process.pid,
                version: descriptor.version,
                protocol,
                additionalField: true,
              },
            })}\n`
          );
        })
        .catch(() => socket.destroy());
    });
    try {
      if (process.platform !== "win32") await privateDirectory(dirname(descriptor.endpoint));
      await new Promise<void>((resolve) => fake.listen(descriptor.endpoint, resolve));
      if (process.platform !== "win32") await chmod(descriptor.endpoint, 0o600);
      await writeDaemonState(runtime, descriptor);
      uiOrigin(await run(directory, ["ui"]));
      assert(stopped);
      assert.notEqual(status(await daemonCommand(directory, "status")).pid, process.pid);
    } finally {
      fake.close();
      await daemonCommand(directory, "stop");
      await cleanup();
    }
  }
});

test("a stale descriptor never blocks startup or signals an unrelated live PID", {
  timeout: 30000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const runtime = await runtimeDirectory(directory, true);
  const instance = randomUUID();
  try {
    await writeDaemonState(runtime, {
      protocol: 2,
      instance,
      endpoint: socketPath(runtime, instance),
      pid: process.pid,
      token: "1".repeat(64),
      version: packageVersion(),
    });
    assert.deepEqual(await daemonCommand(directory, "status"), {
      ok: true,
      data: { running: false },
    });
    assert.equal((await run(directory, ["server", "stop", "--force"])).status, 0);
    uiOrigin(await run(directory, ["ui"]));
    assert.notEqual((await readDaemonState(directory))?.pid, process.pid);
  } finally {
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});

test("orphaned corrupt metadata is replaced", { timeout: 30000 }, async () => {
  const { directory, cleanup } = await fixture();
  try {
    const runtime = await runtimeDirectory(directory, true);
    await writeFile(join(runtime, "daemon.json"), "interrupted write", { mode: 0o600 });
    uiOrigin(await run(directory, ["ui"]));
    assert(await readDaemonState(directory));
  } finally {
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});

test("server stop --force terminates a hung instance and the next command recovers", {
  timeout: 20000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const instance = randomUUID();
  const child = fork(
    new URL("./fixtures/hung-server.mjs", import.meta.url),
    [instanceArgument(instance)],
    {
      detached: true,
      env: { ...process.env, RUNNEL_HOME: directory },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    }
  );
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    await new Promise<unknown>((resolve, reject) => {
      child.once("message", resolve);
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`Hung server exited early (${code})`)));
    });
    const result = await run(directory, ["server", "stop", "--force"]);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, data: { stopped: true } });
    await exited;
    await assert.rejects(stat(`${await runtimeDirectory(directory)}.lock`), { code: "ENOENT" });
    uiOrigin(await run(directory, ["ui"]));
    assert.notEqual(status(await daemonCommand(directory, "status")).pid, child.pid);
  } finally {
    child.kill("SIGKILL");
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});

test("a crashed server releases its ownership lock on the next start", {
  skip: process.platform !== "linux",
  timeout: 45000,
}, async (t) => {
  const { directory, cleanup } = await fixture();
  try {
    uiOrigin(await run(directory, ["ui"]));
    const previous = await readDaemonState(directory);
    assert(previous);
    process.kill(previous.pid, "SIGKILL");
    const started = performance.now();
    while (!(await serverProcessGone(previous.pid))) {
      await delay(10, undefined, { signal: t.signal });
    }
    await stat(`${await runtimeDirectory(directory)}.lock`);
    uiOrigin(await run(directory, ["ui"]));
    const elapsed = performance.now() - started;
    const replacement = await readDaemonState(directory);
    assert(replacement);
    assert.notEqual(replacement.instance, previous.instance);
    assert.equal(status(await daemonCommand(directory, "status")).pid, replacement.pid);
    t.diagnostic(`Crash recovery ${elapsed.toFixed(2)} ms`);
    if (process.env["RUNNEL_ENFORCE_SERVER_BUDGETS"] === "1") {
      assert(elapsed < 1000, `Crash recovery took ${elapsed.toFixed(2)} ms`);
    }
  } finally {
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});

test("two separate UI invocations each produce a usable one-time link", {
  timeout: 30000,
}, async () => {
  const { directory, cleanup } = await fixture();
  try {
    const urls = [];
    for (let i = 0; i < 2; i++) {
      const result = await run(directory, ["ui"]);
      const origin = uiOrigin(result);
      const code = result.stdout.match(/#pair=([a-f0-9]{64})/)?.[1];
      assert(code);
      urls.push({ origin, code });
    }
    for (const { origin, code } of urls) {
      const redeem = () =>
        fetch(`${origin}/api/session`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
      assert.equal((await redeem()).status, 200);
      assert.equal((await redeem()).status, 401);
    }
  } finally {
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});

test("server launch strips NODE_OPTIONS but keeps allowlisted variables", {
  timeout: 30000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const preload = join(directory, "preload.mjs");
  const log = join(directory, "preloads");
  try {
    await writeFile(
      preload,
      `
      import { appendFileSync } from "node:fs";
      appendFileSync(${JSON.stringify(log)}, process.argv[1] + "\\n");
    `
    );
    const result = await run(directory, ["ui"], {
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      NODE_NO_WARNINGS: "1",
      NODE_EXTRA_CA_CERTS: log,
      SSL_CERT_FILE: "synthetic-ca.pem",
      SSL_CERT_DIR: "synthetic-cas",
      RUNNEL_DROPPED_TEST: "synthetic",
      XDG_RUNNEL_TEST: "preserved",
    });
    uiOrigin(result);
    assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), [executable]);
    if (process.platform === "linux") {
      const descriptor: DaemonDescriptor | undefined = await readDaemonState(directory);
      assert(descriptor);
      const env = (await readFile(`/proc/${descriptor.pid}/environ`, "utf8")).split("\0");
      assert(env.includes("XDG_RUNNEL_TEST=preserved"));
      assert(env.includes(`NODE_EXTRA_CA_CERTS=${log}`));
      assert(env.includes("SSL_CERT_FILE=synthetic-ca.pem"));
      assert(env.includes("SSL_CERT_DIR=synthetic-cas"));
      assert(
        !env.some((entry) => /^(NODE_OPTIONS=|NODE_NO_WARNINGS=|RUNNEL_DROPPED_TEST=)/.test(entry))
      );
    }
  } finally {
    await daemonCommand(directory, "stop");
    await cleanup();
  }
});

test("disconnecting explicit inspection cancels the worker without replay", {
  timeout: 5000,
}, async () => {
  const { directory, cleanup } = await fixture();
  const daemon = await startDaemon(directory, { workerEntrypoint });
  try {
    const controller = new AbortController();
    const pending = executeWithDaemon(
      directory,
      { operation: "inspectConnection", env: "hang", connection: "primary" },
      controller.signal
    );
    const deadline = Date.now() + 2000;
    while (!status(await daemonCommand(directory, "status")).worker.active && Date.now() < deadline)
      await delay(10);
    assert(status(await daemonCommand(directory, "status")).worker.active);
    const pid = status(await daemonCommand(directory, "status")).worker.pid;
    controller.abort();
    assert.equal(errorCode(await pending), "OperationCancelled");
    const next = await executeWithDaemon(directory, { operation: "list", env: "fresh" });
    assert(next.ok);
    assert.notEqual(status(await daemonCommand(directory, "status")).worker.pid, pid);
  } finally {
    await daemon.stop();
    await cleanup();
  }
});
