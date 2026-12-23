import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { harness, until } from "./harness.mts";

/** Makes the running server look like it came from another build. */
function pretendUpgrade({ file, record }: ReturnType<typeof harness>) {
  writeFileSync(file("server/server.json"), JSON.stringify({ ...record(), build: "other" }));
}

test("twenty cold clients share one private owner", async (t) => {
  const { file, ok, record } = harness(t);
  for (const command of ["status", "stop"])
    assert.deepEqual(await ok("server", command), { running: false });
  assert(!existsSync(file("server")));
  const results = await Promise.all(Array.from({ length: 20 }, () => ok("connection", "list")));
  for (const result of results) assert.deepEqual(result, { environments: [] });
  const first = record();
  assert.equal((await ok("server", "status")).pid, first.pid);
  if (process.getuid) {
    for (const name of ["server", "server/lock", "server/server.json"])
      assert.equal(lstatSync(file(name)).mode & 0o077, 0);
    assert.equal(lstatSync(first.endpoint).mode & 0o777, 0o600);
  }
});

test("clients recover after SIGKILL, a different build and a broken record", async (t) => {
  const h = harness(t);
  const { file, ok, record } = h;
  await ok("connection", "list");
  const first = record();
  process.kill(first.pid, "SIGKILL");
  await until(async () => !(await ok("server", "status")).running);
  assert(existsSync(file("server/server.json")));
  if (process.platform !== "win32") assert(existsSync(first.endpoint));
  await ok("connection", "list");
  const second = record();
  assert.notEqual(second.instance, first.instance);
  pretendUpgrade(h);
  await ok("connection", "list");
  assert.notEqual(record().instance, second.instance);
  assert.equal((await ok("server", "stop")).stopped, true);
  await until(() => !existsSync(file("server/server.json")));
  for (const broken of ["{broken", Buffer.from([0xff])]) {
    writeFileSync(file("server/server.json"), broken, { mode: 0o600 });
    await ok("connection", "list");
    await ok("server", "stop");
  }
  await ok("connection", "list");
  assert.equal(record().pid, (await ok("server", "status")).pid);
  assert(!existsSync(file("server/server.log")));
});

test("a server that cannot start says why at once", async (t) => {
  const h = harness(t);
  mkdirSync(h.file("server/lock"), { recursive: true, mode: 0o700 });
  const result = await h.run("connection", "list");
  assert.equal(result.code, 1);
  const { code, message } = JSON.parse(result.stdout).error;
  assert.equal(code, "ServerUnavailable");
  assert.match(message, /\(startup CatalogUnavailable\)$/);
});

test("server status cannot prolong idle lifetime", async (t) => {
  const h = harness(t);
  // Applies to the running server; long enough for a slow CLI start to see it running.
  await h.ok("config", "set", "idle-timeout", "4s");
  assert((await h.ok("server", "status")).running);
  await until(async () => !(await h.ok("server", "status")).running);
});

test("a sent request whose owner dies returns OutcomeUnknown and is never replayed", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  assert(
    (
      await api("connection add", {
        env: "work",
        connection: "db",
        uri: "mongodb://localhost",
        offline: true,
      })
    ).ok
  );
  writeFileSync(h.file("slow"), "");
  const { done } = h.start(["databases"]);
  await until(() => existsSync(h.file("waiting")));
  process.kill(h.record().pid, "SIGKILL");
  const result = await done;
  assert.equal(JSON.parse(result.stdout).error.code, "OutcomeUnknown");
  rmSync(h.file("slow"));
  assert.deepEqual(await h.ok("server", "status"), { running: false });
  await h.ok("connection", "list");
});

test("stop waits for an in-flight credential commit and refuses new work", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  writeFileSync(h.file("slow"), "");
  const pending = api("connection add", {
    env: "work",
    connection: "one",
    uri: "mongodb://localhost",
    offline: true,
  });
  await until(() => existsSync(h.file("waiting")));
  const stop = h.ok("server", "stop");
  await until(async () => (await api("overview")).error?.code === "ServerStopping");
  rmSync(h.file("slow"));
  assert.equal((await pending).ok, true);
  assert.deepEqual(await stop, { stopped: true });
  assert.equal((await h.ok("connection", "list")).environments[0].connections[0].name, "one");
  assert.equal(Object.keys(JSON.parse(readFileSync(h.file("keyring.json"), "utf8"))).length, 1);
});

test("socket authentication, framing and an interrupted CLI do not affect the next caller", async (t) => {
  const h = harness(t);
  await h.ok("connection", "list");
  const { endpoint, token } = h.record();
  const { send } = h;
  assert.equal(
    (await send(JSON.stringify({ token: "0".repeat(64), operation: "server stop", input: {} })))
      .error.code,
    "Unauthorized"
  );
  assert.equal((await send("{")).error.code, "InputInvalid");
  assert.equal(
    (await send(JSON.stringify({ token, operation: "connection list", input: { bad: true } })))
      .error.code,
    "InputInvalid"
  );
  const idle = createConnection(endpoint);
  await once(idle, "close");
  assert.equal(h.record().token, token);
  if (process.platform === "win32") return;
  const { api } = await h.pair();
  assert(
    (
      await api("connection add", {
        env: "a",
        connection: "b",
        uri: "mongodb://localhost",
        offline: true,
      })
    ).ok
  );
  writeFileSync(h.file("slow"), "");
  const { child, done } = h.start(["databases"]);
  await until(() => existsSync(h.file("waiting")));
  child.kill("SIGTERM");
  assert.equal((await done).code, 143);
  await until(async () => (await h.ok("server", "status")).active === 0);
  rmSync(h.file("slow"));
});

test("an upgrade lets running work finish before it replaces the server", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  const old = h.record();
  writeFileSync(h.file("slow"), "");
  const work = api("connection add", {
    env: "work",
    connection: "db",
    uri: "mongodb://localhost",
    offline: true,
  });
  await until(() => existsSync(h.file("waiting")));
  pretendUpgrade(h);
  const next = h.ok("connection", "list");
  await delay(200);
  assert.equal(h.record().instance, old.instance);
  rmSync(h.file("slow"));
  assert((await work).ok);
  assert.equal((await next).environments[0].name, "work");
  assert.notEqual(h.record().instance, old.instance);
});

test("an upgrade still runs its command when the old server dies first", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  const old = h.record();
  writeFileSync(h.file("slow"), "");
  const work = api("connection add", {
    env: "work",
    connection: "db",
    uri: "mongodb://localhost",
    offline: true,
  });
  work.catch(() => {});
  await until(() => existsSync(h.file("waiting")));
  pretendUpgrade(h);
  const next = h.ok("config", "set", "theme", "light");
  await delay(200);
  process.kill(old.pid, "SIGKILL");
  assert.equal((await next).theme, "light");
  assert.notEqual(h.record().instance, old.instance);
});

test("the shortest idle timeout still lets a command reach its new server", async (t) => {
  const h = harness(t);
  await h.ok("config", "set", "idle-timeout", "1ms");
  await h.ok("server", "stop");
  await h.ok("config", "set", "idle-timeout", "30m");
});

test("stop cancels a blocked database operation and delivers its outcome", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  assert(
    (
      await api("connection add", {
        env: "work",
        connection: "db",
        uri: "mongodb://localhost",
        offline: true,
      })
    ).ok
  );
  writeFileSync(h.file("slow"), "");
  const pending = h.error("Cancelled", "databases");
  await until(() => existsSync(h.file("waiting")));
  assert.deepEqual(await h.ok("server", "stop"), { stopped: true });
  await pending;
});

test("stop waits for pending history writes before replying", async (t) => {
  const h = harness(t);
  const hook = join(h.dir, "hold-history.mjs");
  writeFileSync(
    hook,
    `
import { existsSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const hold = join(process.env.RUNNEL_HOME, "hold-history");
const waiting = join(process.env.RUNNEL_HOME, "history-waiting");
const realOpen = fsPromises.open;
fsPromises.open = async function (path, ...rest) {
  // By name: the server opens the resolved path, which can differ from RUNNEL_HOME.
  if (basename(String(path)) === "history.jsonl" && existsSync(hold)) {
    writeFileSync(waiting, "");
    while (existsSync(hold)) await delay(10);
  }
  return realOpen.call(this, path, ...rest);
};
syncBuiltinESMExports();
`
  );
  const server = spawn(
    process.execPath,
    ["--import", pathToFileURL(hook).href, join(h.pkg, "dist", "server.js")],
    { cwd: h.dir, env: h.env, stdio: "ignore" }
  );
  const exited = once(server, "close");
  t.after(async () => {
    rmSync(h.file("hold-history"), { force: true });
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGTERM");
      await exited;
    }
  });
  await until(() => existsSync(h.file("server/server.json")));

  writeFileSync(h.file("hold-history"), "");
  await h.error("EnvironmentRequired", "databases");
  await until(() => existsSync(h.file("history-waiting")));

  let replied = false;
  const stop = h.request("server stop").then((reply) => {
    replied = true;
    return reply;
  });
  await delay(200);
  assert.equal(replied, false);

  rmSync(h.file("hold-history"));
  assert.deepEqual(await stop, { ok: true, data: { stopped: true } });
  const lines = readFileSync(h.file("history.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0] ?? "").operation, "databases");
  await exited;
});
