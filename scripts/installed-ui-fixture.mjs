// Copied into an isolated tarball consumer. All credentials and providers are synthetic.
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const base = new URL("./node_modules/@abijith-suresh/runnel/dist/", import.meta.url);
const module = (name) => import(new URL(`${name}.js`, base));
const fixturePath = fileURLToPath(import.meta.url);
const consumerDirectory = fileURLToPath(new URL(".", import.meta.url));
const home = resolve(
  process.env.RUNNEL_HOME ?? fileURLToPath(new URL("./fake-ui-catalog", import.meta.url))
);

assert(
  home.startsWith(`${resolve(consumerDirectory)}${sep}`),
  "Fixtures require an owned consumer catalog"
);

/** Synthetic documents for the data browser; equality filters only. */
function syntheticCollections() {
  const { BSON } = createRequire(new URL("package.json", base))("mongodb");
  const plans = ["pro", "free"];
  const customers = Array.from({ length: 30 }, (_, index) => ({
    _id: new BSON.ObjectId((0x65a1f0000000000000000000n + BigInt(index)).toString(16)),
    name: `customer-${String(index + 1).padStart(2, "0")}`,
    plan: plans[index % 2],
    seats: new BSON.Int32((index % 7) + 1),
    createdAt: new Date(Date.UTC(2026, 0, 1 + index)),
  }));
  let nested = { leaf: "deep-end" };
  for (let depth = 0; depth < 24; depth++) nested = { nested };
  // The first attachment alone exceeds the 512 KiB page budget.
  const attachments = [
    { _id: "oversized", body: "x".repeat(600 * 1024) },
    { _id: "small", body: `${"abcdefghij".repeat(20)}-body-end`, nested },
  ];
  const documents = (name) =>
    name === "customers" ? customers : name === "attachments" ? attachments : [];
  const cursor = (items) => ({
    async *[Symbol.asyncIterator]() {
      yield* items;
    },
    next: async () => items[0] ?? null,
    close: async () => {},
  });
  const matches = (filter) => (document) =>
    Object.entries(filter ?? {}).every(([key, value]) => document[key] === value);
  return {
    listCollections: () =>
      cursor([
        { name: "customers", type: "collection" },
        { name: "invoices", type: "collection" },
        { name: "attachments", type: "collection" },
      ]),
    collection: (name) => ({
      find: (filter, { skip = 0, limit }) =>
        cursor(
          documents(name)
            .filter(matches(filter))
            .slice(skip, skip + limit)
        ),
      aggregate: ([{ $match }]) =>
        cursor([
          {
            count: new BSON.Int32(documents(name).filter(matches($match)).length),
          },
        ]),
    }),
  };
}

async function fakeWorker() {
  const { credentialStore } = await module("secrets");
  const { workerOperations } = await module("worker-operations");
  const { decodeRequest } = await module("worker-protocol");
  const collections = syntheticCollections();
  const pool = () => ({
    database: async () => ({
      command: async () => ({ ok: 1 }),
      admin: () => ({
        listDatabases: async () => ({ databases: [{ name: "accounts" }, { name: "reports" }] }),
      }),
      ...collections,
    }),
    close: async () => {},
  });
  const operations = workerOperations(
    home,
    pool(),
    credentialStore(async () => ({
      getPassword: async () => "mongodb://synthetic:owned-fixture@fixture.invalid/accounts",
      setPassword: async () => {},
      deleteCredential: async () => true,
    })),
    pool
  );
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await operations.close();
    if (process.connected) process.disconnect();
  };
  process.on("disconnect", () => void stop());
  process.on("SIGTERM", () => void stop());
  process.on("message", async (input) => {
    const message = decodeRequest(input);
    if (message.type === "shutdown") {
      stopping = true;
      await operations.close();
      process.send({ type: "shutdownComplete", id: message.id, closed: true }, () => {
        if (process.connected) process.disconnect();
      });
      return;
    }
    if (stopping) return;
    process.send({
      type: "result",
      id: message.id,
      result: await operations.execute(message.request),
    });
  });
  process.send({ type: "ready" });
}

async function fakeDaemon() {
  const { startDaemon } = await module("daemon-server");
  process.env.RUNNEL_UI_FIXTURE_WORKER = "1";
  const daemon = await startDaemon(home, { workerEntrypoint: new URL(import.meta.url) });
  process.send({ type: "ready", descriptor: daemon.descriptor });
  process.on("message", (message) => {
    if (message.type === "stop") void daemon.stop();
  });
  process.on("disconnect", () => void daemon.stop());
  process.on("SIGTERM", () => void daemon.stop());
  await daemon.closed;
  process.disconnect();
}

export async function startInstalledFixture(options = {}) {
  const { startManager } = await module("ui-server");
  const { credentialStore } = await module("secrets");
  const { daemonExchange, daemonCommand } = await module("daemon-client");
  const stored = new Map();
  const stats = { writes: 0, reads: 0, removals: 0, inspections: 0 };
  const children = new Set();
  let daemon, descriptor;
  const secrets = credentialStore(async (id) => ({
    setPassword: async (value) => {
      stats.writes++;
      stored.set(id, value);
    },
    getPassword: async () => {
      stats.reads++;
      return stored.get(id);
    },
    deleteCredential: async () => {
      stats.removals++;
      return stored.delete(id);
    },
  }));
  const manager = await startManager(home, {
    idleTimeoutMs: 60000,
    ...options,
    secrets,
    execute: async (directory, operation, signal) => {
      stats.inspections++;
      // A synthetic unreachable server, so the browser check can see a failed test.
      if (operation.operation === "inspectConnection" && operation.connection === "unreachable")
        return {
          ok: false,
          error: { code: "DatabaseUnavailable", message: "Synthetic unreachable server." },
        };
      const currentStatus = await daemonCommand(directory, "status");
      if (!currentStatus.ok || !currentStatus.data.running) {
        if (daemon && daemon.exitCode === null && daemon.signalCode === null)
          await new Promise((resolveExit) => daemon.once("exit", resolveExit));
        daemon = fork(fixturePath, ["--daemon"], {
          cwd: fileURLToPath(new URL(".", import.meta.url)),
          env: { ...process.env, RUNNEL_HOME: home },
          stdio: ["ignore", "pipe", "pipe", "ipc"],
          execArgv: [],
          windowsHide: true,
        });
        children.add(daemon);
        daemon.once("exit", () => children.delete(daemon));
        await new Promise((resolveReady, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Synthetic daemon did not start")),
            10000
          );
          daemon.once("message", (message) => {
            clearTimeout(timer);
            assert.equal(message.type, "ready");
            descriptor = message.descriptor;
            resolveReady();
          });
          daemon.once("error", reject);
          daemon.once("exit", (code) => {
            clearTimeout(timer);
            if (code) reject(new Error("Synthetic daemon exited"));
          });
        });
      }
      return daemonExchange(descriptor, { action: "execute", request: operation }, signal);
    },
  });
  return {
    ...manager,
    stats: () => ({
      ...stats,
      process: { pid: process.pid, rss: process.memoryUsage().rss, cpu: process.cpuUsage() },
      daemonPids: [...children].map((child) => child.pid),
    }),
    cleanup: async () => {
      await manager.stop();
      await daemonCommand(home, "stop");
      await Promise.all(
        [...children].map(
          (child) =>
            new Promise((resolveExit) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolveExit();
              child.once("exit", resolveExit);
              child.send({ type: "stop" });
            })
        )
      );
    },
  };
}

export function http(origin, path, { method = "GET", body, headers = {} } = {}) {
  return new Promise((resolveResponse, reject) => {
    const req = request(`${origin}${path}`, { method, headers }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (value) => {
        text += value;
      });
      response.on("end", () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {}
        resolveResponse({ status: response.statusCode, headers: response.headers, text, json });
      });
    });
    req.on("error", reject);
    req.setTimeout(10000, () => req.destroy(new Error("HTTP fixture deadline")));
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

export async function pair(manager) {
  const link = new URL(manager.pairingUrl());
  const code = new URLSearchParams(link.hash.slice(1)).get("pair");
  const response = await http(manager.origin, "/api/session", {
    method: "POST",
    body: { code },
    headers: { Origin: manager.origin, "Content-Type": "application/json" },
  });
  assert.equal(response.status, 200, response.text);
  return { token: response.json.token, code };
}

async function installedCliSmoke() {
  const executable = fileURLToPath(new URL("cli.js", base));
  const launcher = fileURLToPath(new URL("./node_modules/.bin/runnel.cmd", import.meta.url));
  const env = {
    ...process.env,
    RUNNEL_HOME: join(home, "cli"),
    RUNNEL_INSTALLED_LAUNCHER: launcher,
  };
  const { daemonCommand } = await module("daemon-client");
  const startupStart = performance.now();
  const child =
    process.platform === "win32"
      ? spawn(
          "powershell.exe",
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "& $env:RUNNEL_INSTALLED_LAUNCHER ui; exit $LASTEXITCODE",
          ],
          { cwd: tmpdir(), env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
        )
      : spawn(process.execPath, [executable, "ui"], {
          cwd: tmpdir(),
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
  let output = "";
  let errors = "";
  let hasLink = false;
  let exited = false;
  const link = Promise.withResolvers();
  const processExit = Promise.withResolvers();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (value) => {
    output += value;
    const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/#pair=[a-f0-9]{64}/)?.[0];
    if (url) {
      hasLink = true;
      link.resolve(url);
    }
  });
  child.stderr.on("data", (value) => {
    errors += value;
  });
  child.once("error", processExit.reject);
  child.once("exit", (status, signal) => {
    exited = true;
    if (status === 0) processExit.resolve();
    else
      processExit.reject(new Error(`Installed UI launcher exited ${status ?? signal}: ${errors}`));
  });
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(`Installed UI startup deadline (link=${hasLink}, exited=${exited}): ${errors}`)
      );
    }, 30000);
  });
  try {
    const [url] = await Promise.race([Promise.all([link.promise, processExit.promise]), deadline]);
    assert.equal(errors, "");
    const origin = new URL(url).origin;
    const page = await http(origin, "/");
    assert.equal(page.status, 200);
    const code = new URLSearchParams(new URL(url).hash.slice(1)).get("pair");
    const session = await http(origin, "/api/session", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: { code },
    });
    assert.equal(session.status, 200, session.text);
    const headers = { Authorization: `Bearer ${session.json.token}` };
    const config = await http(origin, "/api/configuration", { headers });
    assert.equal(config.status, 200, config.text);
    assert.deepEqual(config.json.environments, []);
    const status = await http(origin, "/api/status", { headers });
    const ipc = await daemonCommand(env.RUNNEL_HOME, "status");
    assert.equal(status.status, 200, status.text);
    assert.equal(ipc.ok, true);
    assert.equal(status.json.pid, ipc.data.pid);
    assert.notEqual(status.json.pid, child.pid);
    process.stdout.write(
      `Installed UI launcher exited and server PID ${status.json.pid} served HTTP and IPC. Startup to paired HTTP: ${(performance.now() - startupStart).toFixed(2)} ms.\n`
    );
  } finally {
    clearTimeout(timer);
    child.stdout.destroy();
    child.stderr.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await daemonCommand(env.RUNNEL_HOME, "stop");
  }
}

export async function installedHttpSmoke() {
  const manager = await startInstalledFixture();
  try {
    const page = await http(manager.origin, "/");
    assert.equal(page.status, 200, page.text);
    assert.match(page.headers["content-security-policy"], /default-src 'none'/);
    assert.equal(page.headers["access-control-allow-origin"], undefined);
    const assets = [...page.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(
      (match) => match[1]
    );
    assert(
      assets.some((asset) => asset.endsWith(".js")),
      "Installed HTML needs its compiled bundle"
    );
    for (const asset of assets)
      assert.equal((await http(manager.origin, asset)).status, 200, asset);
    assert.equal((await http(manager.origin, "/api/configuration")).status, 401);
    const { token, code } = await pair(manager);
    const headers = { Authorization: `Bearer ${token}` };
    const config = await http(manager.origin, "/api/configuration", { headers });
    assert.equal(config.status, 200, config.text);
    assert.equal(config.json.settings.idleTimeoutMs, 1800000);
    const revision = config.json.revision;
    assert.match(revision, /^[a-f0-9]{64}$/);
    const operation = (body, extra = {}) =>
      http(manager.origin, "/api/operation", {
        method: "POST",
        body,
        headers: {
          ...headers,
          Origin: manager.origin,
          "Content-Type": "application/json",
          ...extra,
        },
      });
    const uri = "mongodb://synthetic:never-echo-this@owned.invalid/accounts?authSource=auth";
    const saved = await operation({
      action: "registerConnection",
      env: "local",
      connection: "primary",
      uri,
      revision,
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.json.ok, true, saved.text);
    assert.doesNotMatch(saved.text, /never-echo|secretRef|keyring:/);
    assert(!readFileSync(join(home, "catalog.json"), "utf8").includes(uri));
    const after = await http(manager.origin, "/api/configuration", { headers });
    assert.equal(after.json.environments[0].connections[0].name, "primary");
    assert.doesNotMatch(after.text, /never-echo|secretRef|keyring:/);
    assert(!existsSync(join(home, "daemon")));
    assert.deepEqual(manager.stats().writes, 1);
    assert.deepEqual(manager.stats().reads, 0);
    assert.deepEqual(manager.stats().inspections, 0);
    assert.equal(
      (await operation({ action: "settings", patch: { historyEnabled: false }, revision })).status,
      409
    );
    assert.equal(
      (
        await operation(
          { action: "settings", patch: { historyEnabled: false }, revision: after.json.revision },
          { Origin: "http://127.0.0.1:1" }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await http(manager.origin, "/api/configuration", {
          headers: { ...headers, Host: "attacker.invalid" },
        })
      ).status,
      403
    );
    const replay = await http(manager.origin, "/api/session", {
      method: "POST",
      body: { code },
      headers: { Origin: manager.origin, "Content-Type": "application/json" },
    });
    assert.equal(replay.status, 401);
    for (const target of ["/api/configuration?token=x", "/../catalog.json", "/%2e%2e/catalog.json"])
      assert.notEqual((await http(manager.origin, target, { headers })).status, 200);
    assert.equal((await http(manager.origin, "/api/status", { headers })).status, 200);
    assert(!existsSync(join(home, "daemon")));
  } finally {
    await manager.cleanup();
  }
  await installedCliSmoke();
  process.stdout.write(
    "Installed manager assets, offline HTTP management, session/Host/Origin protection and native launcher lifecycle passed\n"
  );
}

/** Synthetic agent operations for the Activity screen; names only, as real history records. */
async function syntheticHistory() {
  const { appendHistory } = await module("history");
  const now = Date.now();
  const rows = [
    ["find", "work", "atlas-main", { status: "success" }, 3],
    ["aggregate", "work", "atlas-main", { status: "success" }, 4],
    ["count", "work", "atlas-main", { status: "success" }, 6],
    ["describe", "work", "unreachable", { status: "error", code: "DatabaseUnavailable" }, 31],
    ["list", "work", "atlas-main", { status: "success" }, 52],
    ["export", "work", "atlas-main", { status: "success" }, 55],
  ];
  for (const [operation, env, connection, outcome, minutes] of rows.reverse())
    await appendHistory(home, {
      timestamp: new Date(now - minutes * 60000).toISOString(),
      durationMs: 12,
      operation,
      targets: { env, connection },
      outcome,
    });
}

if (process.env.RUNNEL_UI_FIXTURE_WORKER === "1") await fakeWorker();
else if (process.argv[2] === "--daemon") await fakeDaemon();
else if (process.argv[2] === "--serve") {
  const manager = await startInstalledFixture();
  process.send({
    type: "ready",
    origin: manager.origin,
    url: manager.pairingUrl(),
    stats: manager.stats(),
  });
  process.on("message", (message) => {
    if (message.type === "stats")
      process.send({ type: "stats", id: message.id, stats: manager.stats() });
    if (message.type === "pair")
      process.send({ type: "pair", id: message.id, url: manager.pairingUrl() });
    if (message.type === "history")
      void syntheticHistory().then(() => process.send({ type: "history", id: message.id }));
    if (message.type === "stop") void manager.cleanup().then(() => process.disconnect());
  });
  process.on("disconnect", () => void manager.cleanup());
  process.on("SIGTERM", () => void manager.cleanup());
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await installedHttpSmoke();
