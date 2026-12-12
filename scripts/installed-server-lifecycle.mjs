// Copied into an isolated tarball consumer. The installed server runs its production code with
// a synthetic credential module and MongoDB client I/O; it never opens a vault or a database.
// Script children and threads import this file first, which then only replaces the vault.
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const consumer = fileURLToPath(new URL(".", import.meta.url));
const base = new URL("./node_modules/@abijith-suresh/runnel/dist/", import.meta.url);
const list = { operation: "list", env: "local", db: "accounts" };
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
};
const events = (home) =>
  existsSync(join(home, "driver-events.jsonl"))
    ? readFileSync(join(home, "driver-events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

/** Replaces the native vault with one synthetic credential, in this process or thread. */
function syntheticVault() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "@napi-rs/keyring")
        return {
          url: `data:text/javascript,${encodeURIComponent(`
            export class AsyncEntry {
              async getPassword() { return "mongodb://synthetic:owned-driver@fixture.invalid/accounts"; }
              async setPassword() { throw new Error("Unexpected synthetic vault write"); }
              async deleteCredential() { throw new Error("Unexpected synthetic vault deletion"); }
            }
          `)}`,
          shortCircuit: true,
        };
      return nextResolve(specifier, context);
    },
  });
}

/** Daemon mode: patch only the driver's external I/O, then start the installed server. */
async function serve(home) {
  assert(home.startsWith(`${resolve(consumer)}${sep}`), "An owned consumer home is required");
  const scenario = JSON.parse(readFileSync(join(home, "fixture.json"), "utf8"));
  const record = (event, extra = {}) =>
    appendFileSync(
      join(home, "driver-events.jsonl"),
      `${JSON.stringify({ event, pid: process.pid, ...extra })}\n`
    );
  const driverUrl = import.meta.resolve("mongodb");
  syntheticVault();
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "mongodb") return { url: driverUrl, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  const { MongoClient } = await import("mongodb");
  const clients = new WeakMap();
  let nextClient = 0;
  const clientId = (client) => {
    if (!clients.has(client)) {
      clients.set(client, ++nextClient);
      record("client-open", { client: nextClient });
    }
    return clients.get(client);
  };
  MongoClient.prototype.connect = async () => {
    throw new Error("Synthetic fixture forbids native database connections");
  };
  MongoClient.prototype.db = function (database) {
    clientId(this);
    return {
      listCollections: (_filter, { signal } = {}) => ({
        async *[Symbol.asyncIterator]() {
          record("operation-start", { database });
          if (scenario.operation === "hang")
            await new Promise((_resolve, reject) =>
              signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
            );
          yield { name: "owned_collection", type: "collection" };
        },
        async close() {},
      }),
    };
  };
  MongoClient.prototype.close = async function () {
    const client = clientId(this);
    record("close-start", { client });
    if (scenario.close === "hang") await new Promise(() => {});
    await new Promise((done) => setTimeout(done, 50));
    record("close-complete", { client });
  };
  const { startDaemon } = await import(new URL("daemon-server.js", base));
  // The server passes children an allowlisted environment, so wrap the installed script child
  // and thread instead. Threads use the unpatched driver, offline unless a script queries.
  const wrapper = (name, body) => {
    writeFileSync(join(home, name), `import ${JSON.stringify(import.meta.url)};\n${body}\n`);
    return pathToFileURL(join(home, name));
  };
  const thread = wrapper(
    "script-thread.mjs",
    `const { executeScriptThread } = await import(${JSON.stringify(new URL("script-thread.js", base).href)});
await executeScriptThread();`
  );
  const scriptEntrypoint = wrapper(
    "script-child.mjs",
    `const { startScriptChild } = await import(${JSON.stringify(new URL("script-child.js", base).href)});
startScriptChild(new URL(${JSON.stringify(thread.href)}));`
  );
  const daemon = await startDaemon(home, { scriptEntrypoint });
  process.send({ type: "ready", descriptor: daemon.descriptor });
  process.on("disconnect", () => void daemon.stop());
  await daemon.closed;
  // Production daemon.ts exits after stop, even if a driver close is still pending.
  process.exit(0);
}

function fixture(name, scenario = {}, idleTimeoutMs = 300000) {
  const home = join(consumer, `server-lifecycle-${Date.now()}-${name}`);
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, "fixture.json"), JSON.stringify(scenario));
  writeFileSync(
    join(home, "catalog.json"),
    JSON.stringify({
      schemaVersion: 3,
      settings: { idleTimeoutMs, scriptTimeoutMs: 300000 },
      environments: {
        local: {
          connections: {
            primary: {
              provider: "mongodb",
              secretRef: "keyring:runnel/synthetic",
              refreshedAt: new Date().toISOString(),
              knownDatabases: ["accounts"],
            },
          },
        },
      },
    }),
    { mode: 0o600 }
  );
  return home;
}

async function ownedServer(home) {
  const child = fork(fileURLToPath(import.meta.url), ["--serve", home], {
    cwd: consumer,
    env: { ...process.env, RUNNEL_HOME: home },
    execArgv: [],
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  child.stdout.resume();
  const exited = new Promise((done) => child.once("exit", (code) => done(code)));
  const descriptor = await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error("Installed server did not start")), 10000);
    child.once("message", (message) => {
      clearTimeout(timer);
      done(message.descriptor);
    });
    child.once("exit", () => reject(new Error(`Installed server failed to start: ${stderr}`)));
  });
  return {
    pid: child.pid,
    descriptor,
    exited,
    async cleanup() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
      assert.equal(stderr, "");
    },
  };
}

/** Runs `runnel server <action>` through the installed launcher (the npm .cmd shim on Windows). */
function installedCommand(home, action) {
  const launcher = join(consumer, "node_modules/.bin/runnel.cmd");
  const child =
    process.platform === "win32"
      ? spawn(
          "powershell.exe",
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "& $env:RUNNEL_INSTALLED_LAUNCHER server $env:RUNNEL_INSTALLED_ACTION; exit $LASTEXITCODE",
          ],
          {
            cwd: consumer,
            env: {
              ...process.env,
              RUNNEL_HOME: home,
              RUNNEL_INSTALLED_LAUNCHER: launcher,
              RUNNEL_INSTALLED_ACTION: action,
            },
            windowsHide: true,
          }
        )
      : spawn(process.execPath, [fileURLToPath(new URL("cli.js", base)), "server", action], {
          cwd: consumer,
          env: { ...process.env, RUNNEL_HOME: home },
          windowsHide: true,
        });
  return new Promise((done, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Installed server ${action} deadline`));
    }, 10000);
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      try {
        assert.equal(code, 0, stderr || stdout);
        assert.equal(stderr, "");
        done(JSON.parse(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
}

/** Every client the server opened was closed, and each close was awaited. */
function closedEveryClient(home, pid) {
  const own = events(home).filter((event) => event.pid === pid);
  const opened = own.filter((event) => event.event === "client-open");
  assert(opened.length > 0, "The production pool did not create a client");
  for (const { client } of opened) {
    const start = own.findIndex((item) => item.event === "close-start" && item.client === client);
    const end = own.findIndex((item) => item.event === "close-complete" && item.client === client);
    assert(start >= 0 && end > start, "The server did not await the driver's close");
  }
}

async function main() {
  const { daemonExchange, daemonCommand } = await import(new URL("daemon-client.js", base));
  const { lock } = await import("proper-lockfile");
  const measurements = {};
  {
    // Reset and stop through the installed CLI close pooled clients; a busy history lock
    // never holds an operation result or the stop acknowledgement.
    const home = fixture("reset-stop");
    const server = await ownedServer(home);
    let release;
    try {
      assert((await daemonExchange(server.descriptor, { action: "execute", request: list })).ok);
      const status = await installedCommand(home, "status");
      assert(status.ok && status.data.running && status.data.pid === server.pid);
      const resetStart = performance.now();
      assert.deepEqual(await installedCommand(home, "reset"), { ok: true, data: { reset: true } });
      measurements.resetMs = performance.now() - resetStart;
      closedEveryClient(home, server.pid);
      release = await lock(join(home, "history", "entries.json"), { realpath: false });
      const completed = await daemonExchange(server.descriptor, {
        action: "execute",
        request: list,
      });
      assert(completed.ok && completed.warning === "HistoryUnavailable");
      const stopStart = performance.now();
      assert.deepEqual(await installedCommand(home, "stop"), { ok: true, data: { stopped: true } });
      assert.equal(await server.exited, 0);
      measurements.stopToExitMs = performance.now() - stopStart;
      closedEveryClient(home, server.pid);
      assert(!alive(server.pid));
    } finally {
      await server.cleanup();
      if (release) await release();
    }
  }
  {
    // Stop cancels an active operation without replay and still closes its client.
    const home = fixture("active-stop", { operation: "hang" });
    const server = await ownedServer(home);
    try {
      const pending = daemonExchange(server.descriptor, { action: "execute", request: list });
      for (let i = 0; i < 400 && !events(home).some((e) => e.event === "operation-start"); i++)
        await new Promise((done) => setTimeout(done, 5));
      assert.deepEqual(await installedCommand(home, "stop"), { ok: true, data: { stopped: true } });
      const result = await pending;
      assert(!result.ok && result.error.code === "WorkerStopped");
      assert.equal(await server.exited, 0);
      assert.equal(events(home).filter((e) => e.event === "operation-start").length, 1);
      closedEveryClient(home, server.pid);
    } finally {
      await server.cleanup();
    }
  }
  {
    // A driver close that never settles cannot hold stop open.
    const home = fixture("hung-close", { close: "hang" });
    const server = await ownedServer(home);
    try {
      assert((await daemonExchange(server.descriptor, { action: "execute", request: list })).ok);
      const start = performance.now();
      assert.deepEqual(await installedCommand(home, "stop"), { ok: true, data: { stopped: true } });
      assert.equal(await server.exited, 0);
      measurements.hungCloseStopMs = performance.now() - start;
      assert(events(home).some((e) => e.event === "close-start"));
      assert(!events(home).some((e) => e.event === "close-complete"));
    } finally {
      await server.cleanup();
    }
  }
  {
    // Scripts run in the installed child and a fresh thread: an edit between runs is picked up.
    const home = fixture("script");
    const server = await ownedServer(home);
    try {
      const path = join(home, "entry.mjs");
      for (const version of [1, 2]) {
        writeFileSync(
          path,
          `export default async ({ db }) => ({ version: ${version}, db: db.databaseName });\n`
        );
        const start = performance.now();
        const result = await daemonExchange(server.descriptor, {
          action: "execute",
          request: {
            operation: "run",
            path,
            env: "local",
            db: "accounts",
            format: "json",
            timeoutMs: 20000,
          },
        });
        measurements[`scriptRun${version}Ms`] = performance.now() - start;
        assert(result.ok, JSON.stringify(result));
        assert.deepEqual(result.data.value, { version, db: "accounts" });
      }
      assert.doesNotMatch(
        readFileSync(join(home, "history", "entries.json"), "utf8"),
        /owned-driver/
      );
      const child = (await installedCommand(home, "status")).data.worker.pid;
      assert(child && child !== server.pid && alive(child));
      assert.deepEqual(await installedCommand(home, "stop"), { ok: true, data: { stopped: true } });
      assert.equal(await server.exited, 0);
      for (let i = 0; i < 400 && alive(child); i++)
        await new Promise((done) => setTimeout(done, 5));
      assert(!alive(child), "The script child outlived the server");
    } finally {
      await server.cleanup();
    }
  }
  {
    // Status polling does not keep an idle server alive, and idle exit closes clients.
    const home = fixture("idle", {}, 400);
    const server = await ownedServer(home);
    try {
      assert((await daemonExchange(server.descriptor, { action: "execute", request: list })).ok);
      const start = performance.now();
      const polling = setInterval(() => void daemonCommand(home, "status"), 20);
      try {
        assert.equal(await server.exited, 0);
      } finally {
        clearInterval(polling);
      }
      measurements.idleToExitMs = performance.now() - start;
      closedEveryClient(home, server.pid);
    } finally {
      await server.cleanup();
    }
  }
  process.stdout.write(
    `${JSON.stringify({ fixture: "installed-server-lifecycle", platform: process.platform, measurements })}\nInstalled server lifecycle checks passed\n`
  );
}

if (!import.meta.main) syntheticVault();
else if (process.argv[2] === "--serve") await serve(resolve(process.argv[3]));
else await main();
