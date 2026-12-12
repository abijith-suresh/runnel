import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Db } from "mongodb";
import { emptyCatalog } from "../dist/catalog.js";
import { daemonCommand, executeWithDaemon, managerLink } from "../dist/daemon-client.js";
import { readDaemonState, runtimeDirectory } from "../dist/daemon-state.js";
import { credentialStore } from "../dist/secrets.js";
import {
  createServerOperations,
  poolCloseTimeoutMs,
  scriptIdleTimeoutMs,
} from "../dist/server-operations.js";
import { serverExecArgv } from "../dist/server-process.js";
import { workerOperations } from "../dist/worker-operations.js";

const list = { operation: "list", env: "local", db: "accounts" };
const driver = fileURLToPath(new URL("./fixtures/server-driver.mjs", import.meta.url));
const executable = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
async function waitFor(check: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await delay(25);
  }
  assert.fail("The lifecycle event did not occur");
}
async function home(t: TestContext, poolIdleTimeoutMs: number, idleTimeoutMs = 0) {
  const directory = await mkdtemp(join(tmpdir(), "runnel-server-"));
  t.after(async () => {
    await daemonCommand(directory, "stop");
    // The stop response arrives before the server releases its ownership lock.
    await waitFor(async () => {
      try {
        await lstat(`${await runtimeDirectory(directory)}.lock`);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
        throw error;
      }
    });
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(
    join(directory, "catalog.json"),
    JSON.stringify({
      ...emptyCatalog(),
      settings: {
        idleTimeoutMs,
        poolIdleTimeoutMs,
        scriptTimeoutMs: 300000,
        historyEnabled: false,
      },
      environments: {
        local: {
          connections: {
            primary: {
              provider: "mongodb",
              secretRef: "keyring:runnel/synthetic",
              knownDatabases: ["accounts", "driver-hang"],
              refreshedAt: new Date().toISOString(),
            },
          },
        },
      },
    })
  );
  return directory;
}
async function startDriver(t: TestContext, directory: string) {
  const child = spawn(process.execPath, [...serverExecArgv, driver], {
    env: { ...process.env, RUNNEL_HOME: directory, RUNNEL_SYNTHETIC_PRIVATE: "fixture-env-secret" },
    stdio: "inherit",
  });
  const exit = new Promise<void>((resolve) => child.once("close", () => resolve()));
  const ready = waitFor(
    async () => (await readFile(join(directory, "ready"), "utf8").catch(() => "")).length > 0
  );
  t.after(async () => {
    try {
      await daemonCommand(directory, "stop");
    } finally {
      child.kill("SIGKILL");
      await exit;
    }
  });
  await Promise.race([
    ready,
    exit.then(() => assert.fail("The fixture server exited before becoming ready")),
    new Promise<never>((_, reject) => child.once("error", reject)),
  ]);
  return { pid: child.pid!, exit };
}

test("idle pools close in the server and the next command opens them in the same process", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 120);
  const { pid } = await startDriver(t, directory);
  const events = () => readFile(join(directory, "pool-events"), "utf8");
  assert((await executeWithDaemon(directory, list)).ok);
  await waitFor(async () => (await events()).includes(`close ${pid}`));
  assert((await executeWithDaemon(directory, list)).ok);
  assert.equal((await readDaemonState(directory))?.pid, pid);
  assert.match(await events(), new RegExp(`^open ${pid}\\nclose ${pid}\\nopen ${pid}\\n`));
});

test("a hung credential read times out and the next queued command succeeds", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  const path = join(directory, "catalog.json");
  const catalog = JSON.parse(await readFile(path, "utf8"));
  catalog.environments.hung = {
    connections: {
      primary: {
        ...catalog.environments.local.connections.primary,
        secretRef: "keyring:runnel/hung",
      },
    },
  };
  await writeFile(path, JSON.stringify(catalog));
  const started = Promise.withResolvers<void>();
  const interrupted = Promise.withResolvers<void>();
  const store = credentialStore(async (key) => ({
    setPassword: async () => {},
    deleteCredential: async () => false,
    async getPassword(signal) {
      if (key !== "hung") return "mongodb://fixture.invalid/accounts";
      started.resolve();
      return new Promise((resolve) => {
        signal?.addEventListener(
          "abort",
          () => {
            interrupted.resolve();
            resolve("mongodb://fixture.invalid/accounts");
          },
          { once: true }
        );
      });
    },
  }));
  let driverCalls = 0;
  const server = createServerOperations(directory, async () =>
    workerOperations(
      directory,
      {
        async database() {
          driverCalls++;
          return {
            listCollections: () => ({
              async *[Symbol.asyncIterator]() {
                yield { name: "owned_collection", type: "collection" };
              },
              async close() {},
            }),
          } as unknown as Db;
        },
        async close() {},
      },
      store
    )
  );
  t.after(() => server.stop());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timed = server.execute({ ...list, env: "hung" }, 250);
  await started.promise;
  const next = server.execute(list);
  assert.equal(server.status().queued, 1);
  t.mock.timers.tick(250);
  const result = await timed;
  assert(!result.ok && result.error.code === "OperationTimedOut");
  await interrupted.promise;
  assert((await next).ok);
  assert.equal(driverCalls, 1);
});

test("reset reports a client whose close never settles instead of claiming it closed", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  const store = credentialStore(async () => ({
    setPassword: async () => {},
    deleteCredential: async () => false,
    getPassword: async () => "mongodb://fixture.invalid/accounts",
  }));
  let opened = 0;
  let hang = false;
  const server = createServerOperations(directory, async () => {
    opened++;
    return workerOperations(
      directory,
      {
        async database() {
          return {
            listCollections: () => ({
              async *[Symbol.asyncIterator]() {
                yield { name: "owned_collection", type: "collection" };
              },
              async close() {},
            }),
          } as unknown as Db;
        },
        close: () => (hang ? new Promise<void>(() => {}) : Promise.resolve()),
      },
      store
    );
  });
  t.after(() => server.stop());
  assert((await server.execute(list)).ok);
  assert.equal(await server.reset(), true);
  assert((await server.execute(list)).ok);
  assert.equal(opened, 2);
  hang = true;
  const started = performance.now();
  assert.equal(await server.reset(), false);
  assert(performance.now() - started < poolCloseTimeoutMs + 1000);
  hang = false;
  // The hung client is retired: the next operation opens fresh clients.
  assert((await server.execute(list)).ok);
  assert.equal(opened, 3);
});
test("disconnecting queued and active non-script clients cancels their work", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  const { pid } = await startDriver(t, directory);
  const events = () => readFile(join(directory, "pool-events"), "utf8").catch(() => "");
  const active = new AbortController();
  const queued = new AbortController();
  const query = { ...list, db: "driver-hang" };
  const first = executeWithDaemon(directory, query, active.signal);
  await waitFor(async () => (await events()).includes("driver-start"));
  const second = executeWithDaemon(directory, query, queued.signal);
  const queuedCount = async () => {
    const reply = await daemonCommand(directory, "status");
    return reply.ok && "worker" in reply.data ? reply.data.worker.queued : -1;
  };
  await waitFor(async () => (await queuedCount()) === 1);
  queued.abort();
  const secondResult = await second;
  assert(!secondResult.ok && secondResult.error.code === "OperationCancelled");
  await waitFor(async () => (await queuedCount()) === 0);
  active.abort();
  const firstResult = await first;
  assert(!firstResult.ok && firstResult.error.code === "OperationCancelled");
  await waitFor(async () => (await events()).includes("driver-abort"));
  assert((await executeWithDaemon(directory, list)).ok);
  assert.equal((await readDaemonState(directory))?.pid, pid);
  assert.equal((await events()).match(/driver-start/g)?.length, 1);
});

function runCLI(directory: string, ...args: string[]) {
  const child = spawnSync(process.execPath, [executable, ...args], {
    cwd: directory,
    env: { ...process.env, RUNNEL_HOME: directory },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(child.stderr, "");
  return { status: child.status, output: child.stdout.trim(), result: JSON.parse(child.stdout) };
}

test("a runaway script times out and the next command uses the same server and pool", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  const { pid } = await startDriver(t, directory);
  assert(runCLI(directory, "list", "-d", "accounts").result.ok);
  const started = join(directory, "script-started");
  await writeFile(
    join(directory, "runaway.mjs"),
    `import { writeFileSync } from "node:fs";
    export default function () {
      writeFileSync(${JSON.stringify(started)}, String(process.pid));
      while (true) {}
    }`
  );
  const run = promisify(execFile)(
    process.execPath,
    [executable, "run", "runaway.mjs", "-d", "accounts", "--timeout", "2s"],
    {
      cwd: directory,
      env: { ...process.env, RUNNEL_HOME: directory },
      timeout: 15000,
      killSignal: "SIGKILL",
    }
  ).then(
    () => assert.fail("Expected the runaway script to time out"),
    (error: { stdout: string; code: number }) => error
  );
  await waitFor(async () => (await readFile(started, "utf8").catch(() => "")).length > 0);
  const scriptPid = Number(await readFile(started, "utf8"));
  const listStart = performance.now();
  assert(runCLI(directory, "list", "-d", "accounts").result.ok);
  const listMs = performance.now() - listStart;
  t.diagnostic(`Concurrent list ${listMs.toFixed(2)} ms`);
  if (process.env["RUNNEL_ENFORCE_SERVER_BUDGETS"] === "1") {
    assert(listMs < 1000, `Concurrent list took ${listMs.toFixed(2)} ms`);
  }
  assert.doesNotThrow(() => process.kill(scriptPid, 0));
  const descriptor = await readDaemonState(directory);
  assert(descriptor);
  const followUp = join(directory, "queued.mjs");
  await writeFile(followUp, "export default () => 'queued result';");
  const queued = { operation: "run", path: followUp, db: "accounts", timeoutMs: 4000 };
  const expired = await executeWithDaemon(directory, { ...queued, timeoutMs: 50 });
  assert(!expired.ok && expired.error.code === "OperationTimedOut");
  assert.match(expired.error.message, /waiting in the queue/);
  const resumed = executeWithDaemon(directory, queued);
  const timedOut = await run;
  assert.equal(timedOut.code, 1);
  const completed = await resumed;
  assert(completed.ok && "value" in completed.data && completed.data.value === "queued result");
  assert.match(JSON.parse(timedOut.stdout).error.code, /^(OperationTimedOut|ScriptTimedOut)$/);
  assert.notEqual(scriptPid, pid);
  assert.throws(() => process.kill(scriptPid, 0), { code: "ESRCH" });
  // Allow for thread startup and prove the deadline interrupted an import already in progress.
  const importHang = join(directory, "import-hang.mjs");
  const importing = join(directory, "import-started");
  await writeFile(
    importHang,
    `import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(importing)}, "started");
    await new Promise(() => {});
    export default () => true;`
  );
  const hung = await executeWithDaemon(directory, { ...queued, path: importHang, timeoutMs: 2000 });
  assert.equal(await readFile(importing, "utf8"), "started");
  assert(!hung.ok && hung.error.code === "OperationTimedOut");
  assert(runCLI(directory, "list", "-d", "accounts").result.ok);
  assert.equal((await readDaemonState(directory))?.pid, pid);
  assert.equal(
    await readFile(join(directory, "pool-events"), "utf8"),
    `open ${pid}
`
  );
  t.diagnostic(`$ runnel run runaway.mjs -d accounts --timeout 2s
${timedOut.stdout.trim()}`);
});

test("cancelling the active script preserves another caller's queued script", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  await startDriver(t, directory);
  const started = join(directory, "cancel-started");
  const activePath = join(directory, "cancel.mjs");
  const queuedPath = join(directory, "survivor.mjs");
  await writeFile(
    activePath,
    `import { writeFileSync } from "node:fs";
    export default function () { writeFileSync(${JSON.stringify(started)}, "ready"); while (true) {} }`
  );
  await writeFile(queuedPath, "export default () => 'survived';");
  const controller = new AbortController();
  const request = { operation: "run", db: "accounts", timeoutMs: 0 };
  const active = executeWithDaemon(directory, { ...request, path: activePath }, controller.signal);
  await waitFor(async () => (await readFile(started, "utf8").catch(() => "")) === "ready");
  const queued = executeWithDaemon(directory, { ...request, path: queuedPath });
  await waitFor(async () => {
    const status = await daemonCommand(directory, "status");
    return status.ok && "worker" in status.data && status.data.worker.queued === 1;
  });
  controller.abort();
  const cancelled = await active;
  assert(!cancelled.ok && cancelled.error.code === "OperationCancelled");
  const survivor = await queued;
  assert(survivor.ok && "value" in survivor.data && survivor.data.value === "survived");
});

test("scripts read and write by name through MongoDB and the fake provider without exposing credentials", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  const catalogPath = join(directory, "catalog.json");
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  catalog.environments.local.connections.primary.knownDatabases.push("readonly");
  catalog.environments.other = {
    connections: {
      reporting: {
        knownDatabases: ["warehouse"],
        refreshedAt: new Date().toISOString(),
        provider: "fake",
        secretRef: "keyring:runnel/fake",
      },
    },
  };
  await writeFile(catalogPath, JSON.stringify(catalog));
  await startDriver(t, directory);
  await writeFile(
    join(directory, "named.mjs"),
    `
    import assert from "node:assert/strict";
    import { inspect as render } from "node:util";
    import { Db, MongoServerError } from ${JSON.stringify(import.meta.resolve("mongodb"))};
    const inspect = (...roots) => {
      const seen = new Set();
      const walk = (item) => {
        if (typeof item === "string") {
          assert.doesNotMatch(item, /fixture-user|fixture-password|fixture[.]invalid|keyring:|fixture-env-secret/);
        } else if (item && (typeof item === "object" || typeof item === "function") && !seen.has(item)) {
          seen.add(item);
          assert.doesNotMatch(render(item, { showHidden: true, showProxy: true }), /fixture-password|fixture[.]invalid/);
          assert.doesNotMatch(render(item), /fixture-password|fixture[.]invalid/);
          walk(Reflect.getPrototypeOf(item));
          for (const key of Reflect.ownKeys(item)) {
            walk(key);
            const descriptor = Reflect.getOwnPropertyDescriptor(item, key);
            walk(descriptor.value);
            walk(descriptor.get);
            walk(descriptor.set);
            if (descriptor.get) {
              let value;
              try { value = Reflect.get(item, key); } catch {}
              walk(value);
            }
          }
        }
      };
      roots.forEach(walk);
    };
    export default async ({ db, args, connect, signal, bson }) => {
      const collection = db.collection("records");
      const cursor = collection.find({}).limit(1);
      const fake = await connect({env: "other", connection: "reporting"});
      inspect(db, db.client, args, connect, signal, collection, cursor, fake, process.env.RUNNEL_SYNTHETIC_PRIVATE);
      assert(db.client);
      assert.throws(() => {
        Db.prototype.__leak = function () { return this.client.s.url; };
      }, TypeError);
      assert.equal(Db.prototype.__leak, undefined);
      assert.equal(db.client.s, undefined);
      assert.equal(db.client.uri, undefined);
      assert.equal(signal.aborted, false);
      const document = { name: args[0], id: new bson.ObjectId("000000000000000000000001") };
      await collection.insertOne(document, { signal });
      assert.equal(document._id, "assigned-id");
      await assert.rejects(collection.insertOne(document, { signal }),
        error => error instanceof MongoServerError && error.code === 11000);
      const perCall = new AbortController();
      perCall.abort(new Error("per-call abort"));
      await assert.rejects(collection.findOne({}, { signal: perCall.signal }), /per-call abort/);
      assert.doesNotMatch(JSON.stringify(db), /fixture-password|fixture[.]invalid/);
      const returned = await collection.findOne({}, { signal });
      assert(returned.id instanceof bson.ObjectId);
      assert.equal(structuredClone(returned).name, args[0]);
      const names = [];
      for await (const item of cursor) names.push(item.name);
      return { names, rows: await fake.rows() };
    };
  `
  );
  const named = runCLI(directory, "run", "named.mjs", "-e", "local", "-d", "accounts", "--", "Ada");
  assert.equal(named.status, 0, named.output);
  assert.deepEqual(named.result.data.value, {
    names: ["Ada"],
    rows: [{ provider: "fake", database: "warehouse" }],
  });
  t.diagnostic(`$ runnel run named.mjs -e local -d accounts -- Ada
${named.output}`);

  const denied = runCLI(
    directory,
    "run",
    "named.mjs",
    "-e",
    "local",
    "-d",
    "readonly",
    "--",
    "Ada"
  );
  assert.equal(denied.status, 1);
  assert.equal(denied.result.error.code, "PermissionDenied");
  assert.doesNotMatch(denied.output, /fixture-user|fixture-password|fixture\.invalid/);

  await writeFile(join(directory, "fake.mjs"), "export default ({db}) => db.rows();");
  assert.deepEqual(runCLI(directory, "run", "fake.mjs", "-e", "other").result.data.value, [
    { provider: "fake", database: "warehouse" },
  ]);

  await writeFile(
    join(directory, "unknown.mjs"),
    "export default ({connect}) => connect({env:'other', connection:'missing'});"
  );
  const unknown = runCLI(directory, "run", "unknown.mjs", "-e", "other");
  assert.equal(unknown.status, 1);
  assert.equal(unknown.result.error.code, "ConnectionNotFound");
  assert.match(unknown.result.error.message, /reporting/);
  t.diagnostic(`$ runnel run unknown.mjs -e other
${unknown.output}`);
});

test("returning from a script cancels unawaited driver work and stops its timers", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 0);
  await startDriver(t, directory);
  const late = join(directory, "late.txt");
  await writeFile(
    join(directory, "leftovers.mjs"),
    `
    import { writeFileSync } from "node:fs";
    export default ({db, signal}) => {
      setTimeout(() => writeFileSync(${JSON.stringify(late)}, "late"), 400);
      void db.collection("unawaited").findOne({}, { signal });
      return "done";
    };
  `
  );
  const result = runCLI(directory, "run", "leftovers.mjs", "-d", "accounts");
  assert.equal(result.result.data?.value, "done", result.output);
  const events = await readFile(join(directory, "script-pool-events"), "utf8");
  assert.match(events, /^timeout-ms=\d+ /);
  const milliseconds = Number(/^timeout-ms=(\d+)/.exec(events)?.[1]);
  assert(milliseconds > 0 && milliseconds <= 300000);
  assert.deepEqual(
    events
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => line.replace(/ \d+$/, "")),
    ["open", "script-query-start", "script-query-aborted", "kill-sessions", "close"]
  );
  await delay(450);
  await assert.rejects(lstat(late), { code: "ENOENT" });
});

test("UI pairing and assets come from the CLI server and a session holds it open", {
  timeout: 30000,
}, async (t) => {
  const directory = await home(t, 100, 500);
  const link = await managerLink(directory);
  assert(link.ok && "url" in link.data && typeof link.data.url === "string");
  const url = new URL(link.data.url);
  const descriptor = await readDaemonState(directory);
  assert(descriptor);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal((await fetch(url.origin)).status, 200);
  const code = new URLSearchParams(url.hash.slice(1)).get("pair");
  const options = {
    method: "POST",
    headers: { Origin: url.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  };
  const session = await fetch(`${url.origin}/api/session`, options);
  assert.equal(session.status, 200);
  const { token } = (await session.json()) as { token: string };
  assert.equal((await fetch(`${url.origin}/api/session`, options)).status, 401);
  await delay(650);
  const headers = { Authorization: `Bearer ${token}` };
  const status = await fetch(`${url.origin}/api/status`, { headers });
  assert.equal(status.status, 200);
  assert.equal(((await status.json()) as { pid: number }).pid, descriptor.pid);
  const stopped = await fetch(`${url.origin}/api/operation`, {
    ...options,
    headers: { ...headers, ...options.headers },
    body: JSON.stringify({ action: "stopServer" }),
  });
  assert.equal(stopped.status, 200);
  await waitFor(async () => (await readDaemonState(directory)) === undefined);
});

test("Linux server budgets with a synthetic driver", {
  skip: process.platform !== "linux",
  timeout: 60000,
}, async (t) => {
  const directory = await home(t, 100);
  const coldHome = join(directory, "cold");
  const start = performance.now();
  const result = execFileSync(process.execPath, [executable, "ui"], {
    env: { ...process.env, RUNNEL_HOME: coldHome },
    encoding: "utf8",
    timeout: 10000,
  });
  const coldMs = performance.now() - start;
  try {
    assert.match(result, /http:\/\/127\.0\.0\.1:\d+\/#pair=/);
  } finally {
    await daemonCommand(coldHome, "stop");
  }
  const { pid } = await startDriver(t, directory);
  const warm: number[] = [];
  for (let i = 0; i < 25; i++) {
    const rawStart = performance.now();
    // Match the synthetic driver's one bounded async collection iteration.
    for await (const item of [{ name: "owned_collection", type: "collection" }]) assert(item.name);
    const rawMs = performance.now() - rawStart;
    const requestStart = performance.now();
    assert((await executeWithDaemon(directory, list)).ok);
    warm.push(performance.now() - requestStart - rawMs);
  }
  await waitFor(async () =>
    (await readFile(join(directory, "pool-events"), "utf8")).includes(`close ${pid}`)
  );
  const rss = () => {
    const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((row) => row.trim().split(/\s+/).map(Number) as [number, number, number]);
    const treeRss = (root: number): number =>
      rows.find(([id]) => id === root)![2] +
      rows
        .filter(([, parent]) => parent === root)
        .reduce((sum, [child]) => sum + treeRss(child), 0);
    return treeRss(pid) * 1024;
  };
  const idleRssBytes = rss();
  const path = join(directory, "idle-script.mjs");
  await writeFile(path, "export default () => true;");
  assert(
    (await executeWithDaemon(directory, { ...list, operation: "run", path, timeoutMs: 2000 })).ok
  );
  const recentScriptRss = rss();
  await delay(scriptIdleTimeoutMs);
  await waitFor(async () => {
    const reply = await daemonCommand(directory, "status");
    return reply.ok && "worker" in reply.data && reply.data.worker.pid === undefined;
  });
  const expiredScriptRss = rss();
  const warmOverheadP95Ms = warm.sort((a, b) => a - b)[Math.ceil(warm.length * 0.95) - 1]!;
  t.diagnostic(
    `idle process tree RSS ${(idleRssBytes / 1e6).toFixed(2)} MB, warm IPC overhead p95 ${warmOverheadP95Ms.toFixed(2)} ms, cold CLI/UI start ${coldMs.toFixed(2)} ms`
  );
  t.diagnostic(
    `idle process tree after a recent script ${(recentScriptRss / 1e6).toFixed(2)} MB, after 30 s script expiry ${(expiredScriptRss / 1e6).toFixed(2)} MB`
  );
  if (process.env["RUNNEL_ENFORCE_SERVER_BUDGETS"] === "1") {
    assert(warmOverheadP95Ms < 50);
    assert(coldMs < 3000);
  }
});
