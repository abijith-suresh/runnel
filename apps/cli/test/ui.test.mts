import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import * as Effect from "effect/Effect";
import { BSON } from "mongodb";
import { readCatalog } from "../dist/catalog.js";
import { daemonCommand, executeWithDaemon, managerLink } from "../dist/daemon-client.js";
import { startDaemon } from "../dist/daemon-server.js";
import { appendHistory, readHistory } from "../dist/history.js";
import type { Provider } from "../dist/providers/provider.js";
import { registerConnection } from "../dist/registration.js";
import { credentialStore } from "../dist/secrets.js";
import { setSettings } from "../dist/settings.js";
import {
  type BrowseRequest,
  browseOperation,
  browseOperations,
  decodeBrowseRequest,
} from "../dist/ui-browse.js";
import { type ManagerOptions, startManager } from "../dist/ui-server.js";
import { workerOperations } from "../dist/worker-operations.js";

const syntheticUri = "mongodb://fixture-user:fixture-password@owned-fixture.invalid/accounts";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}
async function fixture(t: TestContext, options: ManagerOptions = {}) {
  const home = await mkdtemp(join(tmpdir(), "runnel-manager-"));
  const values = new Map<string, string>(),
    calls = { reads: 0, writes: 0, removes: 0 };
  const secrets = credentialStore(async (key) => ({
    async setPassword(value) {
      calls.writes++;
      values.set(key, value);
    },
    async getPassword() {
      calls.reads++;
      return values.get(key);
    },
    async deleteCredential() {
      calls.removes++;
      return values.delete(key);
    },
  }));
  const manager = await startManager(home, { secrets, ...options });
  t.after(async () => {
    await manager.stop();
    await rm(home, { recursive: true, force: true });
  });
  const pairing = () => new URL(manager.pairingUrl()).hash.slice(6);
  const send = (path: string, init: RequestInit = {}, token?: string) =>
    fetch(manager.origin + path, {
      ...init,
      headers: {
        Origin: manager.origin,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
  const session = async () => {
    const response = await send("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: pairing() }),
    });
    assert.equal(response.status, 200);
    return ((await response.json()) as { token: string }).token;
  };
  const configuration = async (token: string) => {
    const r = await send("/api/configuration", {}, token);
    assert.equal(r.status, 200);
    return (await r.json()) as {
      revision: string;
      environments: unknown[];
      settings: { idleTimeoutMs: number; historyEnabled: boolean };
    };
  };
  const operation = async (token: string, input: unknown) =>
    send(
      "/api/operation",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
      token
    );
  return {
    home,
    values,
    calls,
    manager,
    secrets,
    pairing,
    send,
    session,
    configuration,
    operation,
  };
}

test("manager pairs independently once; catalog/settings/status and bundled shell stay offline and redacted", async (t) => {
  const f = await fixture(t),
    code = f.pairing();
  const page = await f.send("/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/);
  assert.equal(page.headers.get("access-control-allow-origin"), null);
  assert.match(page.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.doesNotMatch(page.headers.get("content-security-policy")!, /unsafe-|\*/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const token = await f.session();
  const redeem = () =>
    f.send("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
  assert.equal((await redeem()).status, 200);
  assert.equal((await redeem()).status, 401);
  const current = await f.configuration(token);
  assert.deepEqual(current.environments, []);
  assert.equal(current.settings.idleTimeoutMs, 1800000);
  const status = await f.send("/api/status", {}, token);
  assert.deepEqual(await status.json(), { running: false });
  assert.deepEqual(f.calls, { reads: 0, writes: 0, removes: 0 });
  await assert.rejects(readFile(join(f.home, "catalog.json")));
  await assert.rejects(readFile(join(f.home, "daemon", "daemon.json")));
  const other = await fixture(t);
  assert.equal((await other.send("/api/configuration", {}, token)).status, 401);
  assert.equal((await f.send("/api/configuration")).status, 401);
});

test("loopback authority, origin, target, methods, content type and exact operation contracts reject hostile requests", async (t) => {
  const f = await fixture(t),
    token = await f.session();
  const raw = async (
    path: string,
    headers: Record<string, string>,
    method = "GET",
    data?: string | Buffer
  ) =>
    new Promise<number>((resolve, reject) => {
      const req = request(f.manager.origin, { path, method, headers }, (res) => {
        res.resume();
        res.once("end", () => resolve(res.statusCode!));
      });
      req.on("error", reject);
      req.end(data);
    });
  for (const host of [
    "localhost",
    "attacker.invalid",
    new URL(f.manager.origin).host + ".attacker.invalid",
  ])
    assert.equal(await raw("/", { Host: host }), 403);
  for (const origin of [
    "http://attacker.invalid",
    "null",
    "http://localhost:" + new URL(f.manager.origin).port,
  ]) {
    assert.equal(
      (await f.send("/api/configuration", { headers: { Origin: origin } }, token)).status,
      403
    );
    assert.equal(
      (
        await f.send("/api/session", {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ code: f.pairing() }),
        })
      ).status,
      403
    );
  }
  for (const path of [
    "http://attacker.invalid/",
    "/api/configuration?secret=fixture",
    "/%61pi/configuration",
    "/../index.html",
    "//api/configuration",
    "/assets/../index.html",
  ])
    assert.equal(
      await raw(path, { Host: new URL(f.manager.origin).host, Authorization: `Bearer ${token}` }),
      403
    );
  assert.equal(
    await raw(
      "/api/session",
      { Host: new URL(f.manager.origin).host, "Content-Type": "application/json" },
      "POST",
      "{}"
    ),
    403
  );
  for (const method of ["OPTIONS", "PUT", "DELETE", "HEAD"])
    assert.equal(await raw("/", { Host: new URL(f.manager.origin).host }, method), 403);
  for (const type of [
    "text/plain",
    "application/x-www-form-urlencoded",
    "application/json; charset=utf-8",
  ])
    assert.equal(
      (
        await f.send(
          "/api/operation",
          { method: "POST", headers: { "Content-Type": type }, body: "{}" },
          token
        )
      ).status,
      403
    );
  assert.equal(
    await raw("/", {
      Host: new URL(f.manager.origin).host,
      ...Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`X-Fixture-${i}`, "x"])),
    }),
    403
  );
  assert.equal(
    await raw("/", { Host: new URL(f.manager.origin).host, "Content-Length": "1" }, "GET", "x"),
    400
  );
  assert.equal(
    await raw(
      "/api/session",
      {
        Host: new URL(f.manager.origin).host,
        Origin: f.manager.origin,
        "Content-Type": "application/json",
      },
      "POST",
      Buffer.from([123, 34, 99, 111, 100, 101, 34, 58, 34, 255, 34, 125])
    ),
    400
  );
  const before = await f.configuration(token);
  for (const value of [
    { action: "run", uri: syntheticUri },
    {
      action: "registerConnection",
      env: "local",
      connection: "primary",
      uri: syntheticUri,
      revision: before.revision,
      extra: "unexpected",
    },
    { action: "settings", patch: { uri: syntheticUri }, revision: before.revision },
  ]) {
    const r = await f.operation(token, value);
    assert.equal(r.status, 400);
    assert.doesNotMatch(await r.text(), /fixture-password|owned-fixture/);
  }
  assert.deepEqual(f.calls, { reads: 0, writes: 0, removes: 0 });
});

test("offline two-input save, settings and stale-browser protection never expose stored credentials", async (t) => {
  const f = await fixture(t),
    token = await f.session(),
    initial = await f.configuration(token);
  const save = await f.operation(token, {
    action: "registerConnection",
    env: "local",
    connection: "primary",
    uri: syntheticUri,
    revision: initial.revision,
  });
  assert.equal(save.status, 200);
  assert.doesNotMatch(await save.text(), /fixture-password|secretRef|keyring:|owned-fixture/);
  assert.deepEqual(f.calls, { reads: 0, writes: 1, removes: 0 });
  const config = await f.configuration(token);
  // The host alone is shown so connections can be told apart; nothing else from the string.
  assert.doesNotMatch(JSON.stringify(config), /fixture-password|fixture-user|secretRef|keyring:/);
  assert.match(JSON.stringify(config), /"host":"owned-fixture\.invalid"/);
  assert.deepEqual(f.calls, { reads: 0, writes: 1, removes: 0 });
  const stale = await f.operation(token, {
    action: "settings",
    patch: { historyEnabled: false },
    revision: initial.revision,
  });
  assert.equal(stale.status, 409);
  await Effect.runPromise(setSettings(f.home, { idleTimeoutMs: 1234 }));
  assert.equal(
    (
      await f.operation(token, {
        action: "removeConnection",
        env: "local",
        connection: "primary",
        revision: config.revision,
      })
    ).status,
    409
  );
  const raw = await readFile(join(f.home, "catalog.json"), "utf8");
  assert.doesNotMatch(raw, /fixture-password|mongodb:\/\//);
  assert.equal((await daemonCommand(f.home, "status")).ok, true);
  assert.deepEqual(await (await f.send("/api/status", {}, token)).json(), { running: false });
});

test("explicit tests use registered worker target and permission errors cannot reflect upstream URI text", async (t) => {
  const executed: unknown[] = [];
  const f = await fixture(t, {
    execute: async (_directory, input) => {
      executed.push(input);
      return { ok: false, error: { code: "PermissionDenied", message: syntheticUri } };
    },
  });
  const token = await f.session();
  const revision = (await f.configuration(token)).revision;
  await f.operation(token, {
    action: "registerConnection",
    env: "local",
    connection: "primary",
    uri: syntheticUri,
    revision,
  });
  assert.deepEqual(executed, []);
  const result = await f.operation(token, {
    action: "test",
    env: "local",
    connection: "primary",
  });
  assert.equal(result.status, 400);
  assert.doesNotMatch(await result.text(), /fixture-password|owned-fixture/);
  assert.deepEqual(executed, [
    { operation: "inspectConnection", env: "local", connection: "primary", testOnly: true },
  ]);
  assert.equal(f.calls.reads, 0);
});

test("lost registration response commits exactly once; shutdown drains atomic storage/catalog work", async (t) => {
  const entered = gate(),
    finish = gate(),
    values = new Map<string, string>();
  let writes = 0;
  const secrets = credentialStore(async (key) => ({
    async setPassword(value) {
      writes++;
      entered.release();
      await finish.promise;
      values.set(key, value);
    },
    async getPassword() {
      return values.get(key);
    },
    async deleteCredential() {
      return values.delete(key);
    },
  }));
  const f = await fixture(t, { secrets }),
    token = await f.session(),
    revision = (await f.configuration(token)).revision;
  const req = request(f.manager.origin + "/api/operation", {
    method: "POST",
    headers: {
      Origin: f.manager.origin,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });
  req.on("error", () => {});
  req.end(
    JSON.stringify({
      action: "registerConnection",
      env: "local",
      connection: "primary",
      uri: syntheticUri,
      revision,
    })
  );
  await entered.promise;
  req.destroy();
  let stopped = false;
  const stopping = f.manager.stop().then(() => {
    stopped = true;
  });
  await pause(30);
  assert.equal(stopped, false);
  finish.release();
  await stopping;
  const catalog = await Effect.runPromise(readCatalog(f.home));
  assert(Object.hasOwn(catalog.environments["local"]!.connections, "primary"));
  assert.equal(writes, 1);
  assert.equal(values.size, 1);
  assert.doesNotMatch(JSON.stringify(catalog), /fixture-password/);
});

test("disconnect cancels rotation validation before storage; replacement explicitly validates without listing", async (t) => {
  const entered = gate(),
    cancelled = gate();
  let calls = 0;
  const f = await fixture(t, {
    execute: async (_directory, input, signal) => {
      calls++;
      assert.deepEqual(input, {
        operation: "inspect",
        provider: "mongodb",
        uri: syntheticUri,
        testOnly: true,
      });
      entered.release();
      await new Promise<void>((resolve) =>
        signal!.addEventListener(
          "abort",
          () => {
            cancelled.release();
            resolve();
          },
          { once: true }
        )
      );
      return { ok: false, error: { code: "OperationCancelled", message: syntheticUri } };
    },
  });
  const token = await f.session();
  await f.operation(token, {
    action: "registerConnection",
    env: "local",
    connection: "primary",
    uri: syntheticUri,
    revision: (await f.configuration(token)).revision,
  });
  const revision = (await f.configuration(token)).revision;
  const controller = new AbortController();
  const pending = f
    .send(
      "/api/operation",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "replaceCredential",
          env: "local",
          connection: "primary",
          uri: syntheticUri,
          revision,
        }),
        signal: controller.signal,
      },
      token
    )
    .catch(() => undefined);
  await entered.promise;
  controller.abort();
  await cancelled.promise;
  await pending;
  assert.equal(calls, 1);
  assert.equal(f.calls.writes, 1);
  assert.equal((await f.configuration(token)).revision, revision);
});

test("pairing/session expiry and metadata polling cannot prolong manager or daemon idle lifetime", {
  timeout: 5000,
}, async (t) => {
  const f = await fixture(t, { pairingTimeoutMs: 30, sessionTimeoutMs: 80, idleTimeoutMs: 300 });
  const code = f.pairing();
  await pause(40);
  assert.equal(
    (
      await f.send("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      })
    ).status,
    401
  );
  const token = await f.session();
  await f.configuration(token);
  await pause(90);
  assert.equal((await f.send("/api/status", {}, token)).status, 401);
  await f.manager.closed;
  const other = await fixture(t, { idleTimeoutMs: 150 });
  const next = await other.session();
  let reads = 0;
  const poll = setInterval(() => {
    void other
      .send("/api/status", {}, next)
      .then(() => {
        reads++;
      })
      .catch(() => {});
  }, 20);
  try {
    await other.manager.closed;
  } finally {
    clearInterval(poll);
  }
  assert(reads > 1);
  assert.deepEqual(other.calls, { reads: 0, writes: 0, removes: 0 });
  const third = await fixture(t);
  await Effect.runPromise(setSettings(third.home, { idleTimeoutMs: 200 }));
  const daemon = await startDaemon(third.home);
  t.after(() => daemon.stop());
  const thirdToken = await third.session();
  const timer = setInterval(() => {
    void third.send("/api/status", {}, thirdToken).catch(() => {});
  }, 20);
  try {
    await daemon.closed;
  } finally {
    clearInterval(timer);
  }
  assert.deepEqual(await (await third.send("/api/status", {}, thirdToken)).json(), {
    running: false,
  });
});

test("manager stop interrupts an incomplete HTTP body without entering credential storage", {
  timeout: 3000,
}, async (t) => {
  const f = await fixture(t),
    token = await f.session();
  const req = request(f.manager.origin + "/api/operation", {
    method: "POST",
    headers: {
      Origin: f.manager.origin,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Content-Length": "60000",
    },
  });
  req.on("error", () => {});
  const closed = new Promise<void>((resolve) => req.once("close", resolve));
  req.write("{");
  await pause(30);
  const start = performance.now();
  await f.manager.stop();
  await closed;
  assert(performance.now() - start < 1000);
  assert.equal(f.calls.writes, 0);
});

test("every UI operation answers with names, hosts and codes only; no response carries a connection string", async (t) => {
  const first =
    "mongodb://leak-user:leak-password-one@first-host.invalid:27017/app?authSource=admin";
  const second = "mongodb+srv://leak-user:leak-password-two@second-host.invalid/app?tls=true";
  const third = "mongodb://other-user:leak-password-three@third-host.invalid/reports";
  const leaks =
    /leak-user|other-user|leak-password|mongodb(\+srv)?:\/\/|secretRef|keyring:|authSource|tls=/;
  const executed: unknown[] = [];
  let failNext = false;
  const stopServer = gate();
  const f = await fixture(t, {
    stopServer: async () => stopServer.release(),
    execute: async (_directory, input) => {
      executed.push(input);
      if (failNext) {
        failNext = false;
        return { ok: false, error: { code: "AuthenticationFailed", message: first } };
      }
      return { ok: true, data: { databases: ["admin", "app", "identity"], truncated: false } };
    },
  });
  const token = await f.session();
  const texts: string[] = [];
  const get = async (path: string) => {
    const response = await f.send(path, {}, token);
    const text = await response.text();
    texts.push(text);
    return { status: response.status, json: JSON.parse(text) };
  };
  const config = async () => (await get("/api/configuration")).json;
  const operate = async (body: Record<string, unknown>) => {
    const revision = (await config()).revision;
    const response = await f.operation(token, { ...body, revision });
    const text = await response.text();
    texts.push(text);
    return { status: response.status, json: JSON.parse(text) };
  };
  const test = async (env: string, connection: string) => {
    const response = await f.operation(token, { action: "test", env, connection });
    const text = await response.text();
    texts.push(text);
    return { status: response.status, json: JSON.parse(text) };
  };
  const connection = async (env: string, name: string) =>
    (await config()).environments
      .find((e: { name: string }) => e.name === env)
      ?.connections.find((c: { name: string }) => c.name === name);

  // Add: a new environment comes with its first connection. Saving contacts no database.
  assert.equal(
    (await operate({ action: "registerConnection", env: "work", connection: "main", uri: first }))
      .status,
    200
  );
  assert.equal(
    (
      await operate({
        action: "registerConnection",
        env: "work",
        connection: "reports",
        uri: third,
      })
    ).status,
    200
  );
  assert.deepEqual(executed, []);
  assert.deepEqual(await connection("work", "main"), {
    name: "main",
    provider: "mongodb",
    knownDatabases: [],
    host: "first-host.invalid:27017",
    status: { state: "untested" },
  });
  // Test: databases become known and the status is kept in memory; a failure shows its code.
  // Refreshing known databases does not make an open page's next change stale.
  const before = (await config()).revision;
  assert.equal((await test("work", "main")).status, 200);
  assert.equal((await config()).revision, before);
  assert.deepEqual((await connection("work", "main")).status, { state: "ok" });
  assert.deepEqual((await connection("work", "main")).knownDatabases, ["admin", "app", "identity"]);
  failNext = true;
  assert.equal((await test("work", "reports")).status, 400);
  assert.deepEqual((await connection("work", "reports")).status, {
    state: "failed",
    error: { code: "AuthenticationFailed", message: "MongoDB rejected the credentials." },
  });
  // Replace: the new string is checked first, then stored; the old one is deleted.
  const removesBefore = f.calls.removes;
  assert.equal(
    (await operate({ action: "replaceCredential", env: "work", connection: "main", uri: second }))
      .status,
    200
  );
  assert.equal(f.calls.removes, removesBefore + 1);
  assert.deepEqual(executed.at(-1), {
    operation: "inspect",
    provider: "mongodb",
    uri: second,
    testOnly: true,
  });
  const replaced = await connection("work", "main");
  assert.equal(replaced.host, "second-host.invalid");
  assert.deepEqual(replaced.status, { state: "untested" });
  assert.deepEqual(replaced.knownDatabases, ["admin", "app", "identity"]);
  // Rename keeps the credential; a taken name is refused.
  assert.equal(
    (
      await operate({
        action: "renameConnection",
        env: "work",
        connection: "main",
        name: "reports",
      })
    ).status,
    400
  );
  assert.equal(
    (
      await operate({
        action: "renameConnection",
        env: "work",
        connection: "main",
        name: "primary",
      })
    ).status,
    200
  );
  assert.equal((await connection("work", "primary")).host, "second-host.invalid");
  assert.equal(await connection("work", "main"), undefined);
  assert.equal(
    (await operate({ action: "renameEnvironment", env: "work", name: "office" })).status,
    200
  );
  assert.deepEqual(
    (await config()).environments.map((e: { name: string }) => e.name),
    ["office"]
  );
  // A fresh manager reads hosts once from credential storage, never from the catalog.
  const readsBefore = f.calls.reads;
  const fresh = await startManager(f.home, { secrets: f.secrets });
  t.after(() => fresh.stop());
  const freshCode = new URL(fresh.pairingUrl()).hash.slice(6);
  const freshSession = await fetch(`${fresh.origin}/api/session`, {
    method: "POST",
    headers: { Origin: fresh.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code: freshCode }),
  });
  const freshToken = ((await freshSession.json()) as { token: string }).token;
  const freshConfig = await fetch(`${fresh.origin}/api/configuration`, {
    headers: { Origin: fresh.origin, Authorization: `Bearer ${freshToken}` },
  });
  const freshText = await freshConfig.text();
  texts.push(freshText);
  assert.match(freshText, /second-host\.invalid/);
  assert.match(freshText, /third-host\.invalid/);
  assert.equal(f.calls.reads, readsBefore + 2);
  // Settings: idle pool close, server idle exit, history size and theme.
  assert.equal(
    (
      await operate({
        action: "settings",
        patch: {
          poolIdleTimeoutMs: 120000,
          idleTimeoutMs: 600000,
          historyLimit: 50,
          theme: "dark",
        },
      })
    ).status,
    200
  );
  assert.deepEqual((await config()).settings, {
    idleTimeoutMs: 600000,
    poolIdleTimeoutMs: 120000,
    scriptTimeoutMs: 300000,
    historyEnabled: true,
    historyLimit: 50,
    theme: "dark",
  });
  for (const patch of [{ historyLimit: 5 }, { theme: "blue" }, { uri: first }])
    assert.equal((await operate({ action: "settings", patch })).status, 400);
  // Activity lists recorded operations, newest first, by name.
  assert.deepEqual((await get("/api/activity")).json, { entries: [] });
  for (const operation of ["find", "count"] as const)
    await appendHistory(f.home, {
      timestamp: new Date().toISOString(),
      durationMs: 3,
      operation,
      targets: { env: "office", connection: "primary" },
      outcome:
        operation === "find"
          ? { status: "success" }
          : { status: "error", code: "AuthenticationFailed" },
    });
  const activity = (await get("/api/activity")).json as { entries: { operation: string }[] };
  assert.deepEqual(
    activity.entries.map((entry) => entry.operation),
    ["count", "find"]
  );
  // Remove: one connection, then the environment with the rest; credentials are deleted.
  const removes = f.calls.removes;
  assert.equal(
    (await operate({ action: "removeConnection", env: "office", connection: "primary" })).status,
    200
  );
  assert.equal((await operate({ action: "removeEnvironment", env: "office" })).status, 200);
  assert.equal(f.calls.removes, removes + 2);
  assert.equal(f.values.size, 0);
  assert.deepEqual((await config()).environments, []);
  // Stop server: answered first, then the server and this manager stop.
  const stop = await f.operation(token, { action: "stopServer" });
  texts.push(await stop.text());
  assert.equal(stop.status, 200);
  await stopServer.promise;
  await f.manager.closed;
  for (const text of texts) assert.doesNotMatch(text, leaks);
  assert.doesNotMatch(await readFile(join(f.home, "catalog.json"), "utf8"), leaks);
});

test("the browser API reaches only read-only provider operations", async (t) => {
  const executed: unknown[] = [];
  const f = await fixture(t, {
    execute: async (_directory, input) => {
      executed.push(input);
      return { ok: true, data: { databases: [], truncated: false } };
    },
  });
  const token = await f.session();
  const target = { env: "work", connection: "main", db: "app", collection: "users" };
  const browse = (body: unknown) =>
    f.send(
      "/api/browse",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      token
    );
  for (const body of [
    { action: "aggregate", ...target, pipeline: '[{"$out":"copy"}]' },
    { action: "export", ...target, output: "/tmp/out.json" },
    { action: "run", ...target, path: "/tmp/script.mjs" },
    { action: "insert", ...target, document: "{}" },
    { action: "update", ...target, filter: "{}", update: '{"$set":{"a":1}}' },
    { action: "delete", ...target, filter: "{}" },
    { action: "drop", ...target },
    { action: "find", ...target, filter: "{}", limit: 1, skip: 0, pipeline: "[]" },
    { action: "find", ...target, filter: "{}", limit: 1, skip: 0, operation: "aggregate" },
    { action: "count", ...target, filter: "{}", operation: "run" },
    { action: "collections", env: "work", connection: "main", db: "app", uri: "mongodb://x" },
    { action: "find", ...target, filter: "{}", limit: 1001, skip: 0 },
  ]) {
    const response = await browse(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      "RequestInvalid"
    );
  }
  assert.deepEqual(executed, []);
  const saved = await f.operation(token, {
    action: "registerConnection",
    env: "work",
    connection: "main",
    uri: syntheticUri,
    revision: (await f.configuration(token)).revision,
  });
  assert.equal(saved.status, 200);
  // Every accepted request maps to a provider operation that reads.
  const accepted = [
    { action: "databases", env: "work", connection: "main" },
    { action: "collections", env: "work", connection: "main", db: "app" },
    { action: "find", ...target, filter: "{}", sort: '{"_id":1}', limit: 20, skip: 40 },
    { action: "count", ...target, filter: "{}" },
  ] satisfies BrowseRequest[];
  for (const body of accepted) {
    assert.deepEqual(decodeBrowseRequest(body), body);
    assert(browseOperations.includes(browseOperation(body).operation as never));
    await browse(body);
  }
  assert.deepEqual(
    executed.map((operation) => (operation as { operation: string }).operation),
    ["inspectConnection", "list", "find", "count"]
  );
  for (const operation of executed)
    for (const key of ["pipeline", "path", "output", "uri"])
      assert(!Object.hasOwn(operation as object, key));
  assert.deepEqual(browseOperations, ["inspectConnection", "list", "find", "count"]);
});

test("the browser lists, finds, pages and counts through MongoDB and a fake provider", async (t) => {
  const uri = "mongodb://browse-user:browse-password@browse-host.invalid/app";
  const documents = ["ada", "grace", "linus"].map((name, index) => ({
    _id: new BSON.ObjectId(`64b7f0000000000000000${index}aa`),
    name,
    visits: new BSON.Long(index),
  }));
  const filters: unknown[] = [];
  const list = <T,>(items: T[]) => ({
    async *[Symbol.asyncIterator]() {
      yield* items;
    },
    next: async () => items[0] ?? null,
    close: async () => {},
  });
  const pool = {
    database: async () => ({
      admin: () => ({
        listDatabases: async () => ({ databases: [{ name: "app" }, { name: "admin" }] }),
      }),
      listCollections: () =>
        list([
          { name: "users", type: "collection" },
          { name: "orders", type: "collection" },
        ]),
      collection: () => ({
        find: (filter: unknown, options: { skip: number; limit: number }) => {
          filters.push(filter);
          return list(documents.slice(options.skip, options.skip + options.limit));
        },
        aggregate: () => list([{ count: new BSON.Int32(3) }]),
      }),
    }),
    close: async () => {},
  };
  const fake: Provider = {
    name: "fake",
    schemes: ["fake"],
    validateConnection() {},
    async test() {},
    async listDatabases() {
      return { databases: ["warehouse"], truncated: false };
    },
    async listCollections(target) {
      return {
        ok: true,
        data: {
          env: target.env,
          db: target.db,
          collections: [{ name: "fake-users", type: "table" }],
          truncated: false,
        },
      };
    },
    async describe() {
      throw new Error("Not used");
    },
    async query(request, target) {
      const base = {
        env: target.env,
        db: target.db,
        collection: request.collection,
        format: "ejson" as const,
      };
      return request.operation === "count"
        ? { ok: true, data: { ...base, count: 42 } }
        : {
            ok: true,
            data: {
              ...base,
              documents: [{ from: "fake" }],
              truncated: true,
              truncationReason: "documents",
              limits: { documents: 1, bytes: 512 * 1024 },
            },
          };
    },
    async scriptDatabase() {
      throw new Error("Not used");
    },
    mapError: () => ({ ok: false, error: { code: "DatabaseOperationFailed", message: "x" } }),
    close: async () => {},
  };
  const executed: string[] = [];
  let operations: ReturnType<typeof workerOperations> | undefined;
  const f = await fixture(t, {
    execute: async (directory, input, signal) => {
      executed.push((input as { operation: string }).operation);
      operations ??= workerOperations(directory, pool as never, f.secrets, undefined, [() => fake]);
      return operations.execute(input as never, signal);
    },
  });
  t.after(() => operations?.close());
  const token = await f.session();
  const texts: string[] = [];
  const browse = async (body: Record<string, unknown>) => {
    const response = await f.send(
      "/api/browse",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      token
    );
    const text = await response.text();
    texts.push(text);
    return { status: response.status, json: JSON.parse(text) };
  };
  for (const connection of ["main", "warehouse"]) {
    const revision = (await f.configuration(token)).revision;
    const saved = await f.operation(token, {
      action: "registerConnection",
      env: "work",
      connection,
      uri,
      revision,
    });
    assert.equal(saved.status, 200);
  }
  const path = join(f.home, "catalog.json");
  const catalog = JSON.parse(await readFile(path, "utf8"));
  catalog.environments.work.connections.warehouse.provider = "fake";
  await writeFile(path, JSON.stringify(catalog));

  const main = { env: "work", connection: "main" };
  assert.deepEqual((await browse({ action: "databases", ...main })).json.data, {
    databases: ["admin", "app"],
    truncated: false,
  });
  const collections = await browse({ action: "collections", ...main, db: "app" });
  assert.deepEqual(
    collections.json.data.collections.map((c: { name: string }) => c.name),
    ["users", "orders"]
  );
  const query = { ...main, db: "app", collection: "users" };
  const first = await browse({ action: "find", ...query, filter: "", limit: 2, skip: 0 });
  assert.equal(first.status, 200);
  assert.deepEqual(first.json.data.documents[0], {
    _id: { $oid: "64b7f00000000000000000aa" },
    name: "ada",
    visits: { $numberLong: "0" },
  });
  assert.equal(first.json.data.documents.length, 2);
  assert.equal(first.json.data.truncated, true);
  assert.equal(first.json.data.truncationReason, "documents");
  const second = await browse({
    action: "find",
    ...query,
    filter: '{"name":{"$ne":"ada"}}',
    sort: '{"name":1}',
    limit: 2,
    skip: 2,
  });
  assert.deepEqual(
    second.json.data.documents.map((d: { name: string }) => d.name),
    ["linus"]
  );
  assert.equal(second.json.data.truncated, false);
  assert.deepEqual(filters.at(-1), { name: { $ne: "ada" } });
  assert.deepEqual((await browse({ action: "count", ...query, filter: "{}" })).json.data, {
    count: "3",
  });
  const invalid = await browse({ action: "find", ...query, filter: "[1]", limit: 2, skip: 0 });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, "InputInvalid");

  const warehouse = { env: "work", connection: "warehouse", db: "warehouse" };
  assert.deepEqual(
    (await browse({ action: "databases", env: "work", connection: "warehouse" })).json.data
      .databases,
    ["warehouse"]
  );
  assert.equal(
    (await browse({ action: "collections", ...warehouse })).json.data.collections[0].name,
    "fake-users"
  );
  const fakeFind = await browse({
    action: "find",
    ...warehouse,
    collection: "fake-users",
    filter: "{}",
    limit: 1,
    skip: 0,
  });
  assert.deepEqual(fakeFind.json.data, {
    documents: [{ from: "fake" }],
    truncated: true,
    truncationReason: "documents",
    limits: { documents: 1, bytes: 512 * 1024 },
  });
  assert.deepEqual(
    (await browse({ action: "count", ...warehouse, collection: "fake-users", filter: "{}" })).json
      .data,
    { count: "42" }
  );
  assert(
    executed.every((operation) => (browseOperations as readonly string[]).includes(operation))
  );
  for (const text of texts) assert.doesNotMatch(text, /browse-user|browse-password|mongodb:\/\//);
});

test("browsing in the UI is not recorded in history; the same query from the CLI is", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "runnel-browse-history-"));
  const values = new Map<string, string>();
  const secrets = credentialStore(async (key) => ({
    async setPassword(value) {
      values.set(key, value);
    },
    async getPassword() {
      return values.get(key);
    },
    async deleteCredential() {
      return values.delete(key);
    },
  }));
  const list = <T,>(items: T[]) => ({
    async *[Symbol.asyncIterator]() {
      yield* items;
    },
    next: async () => items[0] ?? null,
    close: async () => {},
  });
  const pool = {
    database: async () => ({
      admin: () => ({ listDatabases: async () => ({ databases: [{ name: "app" }] }) }),
      listCollections: () => list([{ name: "users", type: "collection" }]),
      collection: () => ({
        find: () => list([{ name: "ada" }]),
        aggregate: () => list([{ count: new BSON.Int32(1) }]),
      }),
    }),
    close: async () => {},
  };
  await Effect.runPromise(
    registerConnection(home, { env: "work", connection: "main", uri: syntheticUri }, secrets)
  );
  const daemon = await startDaemon(home, {
    openOperations: async () => workerOperations(home, pool as never, secrets),
  });
  t.after(async () => {
    await daemon.stop();
    await rm(home, { recursive: true, force: true });
  });
  const opened = await managerLink(home);
  assert(opened.ok && "url" in opened.data);
  const link = new URL(opened.data.url);
  const post = (path: string, body: unknown, token?: string) =>
    fetch(link.origin + path, {
      method: "POST",
      headers: {
        Origin: link.origin,
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const session = await post("/api/session", { code: link.hash.slice(6) });
  const { token } = (await session.json()) as { token: string };
  const target = { env: "work", connection: "main" };
  const query = { ...target, db: "app", collection: "users", filter: "{}" };
  for (const body of [
    { action: "databases", ...target },
    { action: "collections", ...target, db: "app" },
    { action: "find", ...query, limit: 20, skip: 0 },
    { action: "count", ...query },
  ]) {
    const response = await post("/api/browse", body, token);
    assert.equal(response.status, 200, await response.text());
  }
  assert.deepEqual(await readHistory(home), []);
  const cli = await executeWithDaemon(home, {
    operation: "find",
    ...query,
    format: "ejson",
    limit: 20,
  });
  assert.equal(cli.ok, true);
  assert.deepEqual(
    (await readHistory(home)).map((entry) => entry.operation),
    ["find"]
  );
});
