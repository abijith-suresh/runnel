import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ERRORS } from "../src/protocol.ts";
import { harness, until } from "./harness.mts";
import { mongod } from "./mongod.mts";

const secret = "planted-db-password";
const uri = `mongodb://user:${secret}@localhost:27017/records`;
// Offline, so nothing here ever connects to a real local database.
const input = { env: "work", connection: "primary", uri, offline: true };

test("concurrent writes, renames and removals preserve references and keep credentials private", async (t) => {
  const h = harness(t);
  Object.assign(h.env, { MONGODB_URI: uri, XDG_UNRELATED: secret });
  const { api, token, code } = await h.pair();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => api("connection add", { ...input, connection: `db${i}` }))
  );
  assert(results.every((r) => r.ok));
  const entries = () => Object.keys(JSON.parse(readFileSync(h.file("keyring.json"), "utf8")));
  assert.equal(entries().length, 8);
  const collision = await Promise.all([api("connection add", input), api("connection add", input)]);
  assert.equal(collision.filter((r) => r.ok).length, 1);
  assert.equal(collision.find((r) => !r.ok).error.code, "NameTaken");
  assert.equal(entries().length, 9);
  const { env, connection } = input;
  const overview = await api("overview");
  assert.equal(overview.data.environments[0].connections[0].host, "localhost:27017");
  assert(!JSON.stringify(overview).includes("secretRef"));
  assert.equal(
    (await api("connection rename", { env, connection, name: "db1" })).error.code,
    "NameTaken"
  );
  assert((await api("connection rename", { env, connection, name: "main" })).ok);
  assert((await api("environment rename", { env, name: "prod" })).ok);
  const list = await h.ok("connection", "list");
  assert.equal(list.environments[0].connections.length, 9);
  assert(!JSON.stringify(list).includes("host"));
  const removed = await h.run("connection", "remove", "main", "-e", "prod");
  assert.equal(removed.code, 0);
  assert.equal(entries().length, 8);
  const failure = await h.run("find", "logs", "--filter", JSON.stringify({ secret }));
  assert.equal(JSON.parse(failure.stdout).error.code, "ConnectionRequired");
  const history = await h.ok("history");
  assert.equal(history.entries[0].error, "ConnectionRequired");
  const { pid } = h.record();
  if (process.platform === "linux") {
    for (const name of ["cmdline", "environ"])
      assert(!readFileSync(`/proc/${pid}/${name}`, "utf8").includes(secret));
  }
  writeFileSync(h.file("fail-delete"), "", { mode: 0o600 });
  const cleanup = await h.run("environment", "remove", "prod");
  const warning = JSON.parse(cleanup.stdout).warning;
  assert.equal(cleanup.code, 0);
  assert.equal(warning.code, "CredentialLeftBehind");
  assert.equal(cleanup.stderr, warning.message);
  assert.deepEqual(await h.ok("connection", "list"), { environments: [] });
  await h.ok("server", "stop");
  // It lets go of its lock a moment after the answer, and writes nothing after that. Its process ID
  // wouldn't say when: Windows soon gives it to another process.
  const lock = new DatabaseSync(h.file("server/lock"));
  await until(() => {
    try {
      lock.exec("BEGIN EXCLUSIVE");
      return true;
    } catch {
      return false;
    }
  });
  lock.close();
  const output = JSON.stringify([
    results,
    collision,
    overview,
    list,
    removed,
    failure,
    history,
    cleanup,
  ]);
  assert(!output.includes(secret));
  for (const path of readdirSync(h.home, { recursive: true, encoding: "utf8" })) {
    const file = h.file(path);
    if (!lstatSync(file).isFile() || path === "keyring.json") continue;
    const text = readFileSync(file, "utf8");
    for (const value of [secret, token, code]) assert(!text.includes(value));
    if (process.getuid) assert.equal(lstatSync(file).mode & 0o077, 0);
  }
});

test("locked store, partial native failure and failed catalog replacement never publish a credential", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  for (const flag of ["locked", "fail-write"]) {
    writeFileSync(h.file(flag), "");
    const failure = await api("connection add", input);
    assert.equal(failure.error.code, "CredentialStoreUnavailable");
    assert(!JSON.stringify(failure).includes(secret));
    rmSync(h.file(flag));
    assert(!existsSync(h.file("catalog.json")));
  }
  const vault = () => JSON.parse(readFileSync(h.file("keyring.json"), "utf8"));
  assert.deepEqual(vault(), {});
  writeFileSync(h.file("slow"), "");
  const pending = api("connection add", input);
  await until(() => existsSync(h.file("waiting")));
  mkdirSync(h.file("catalog.json"));
  rmSync(h.file("slow"));
  assert.equal((await pending).error.code, "CatalogUnavailable");
  assert.deepEqual(vault(), {});
  assert(!readdirSync(h.home).some((file) => file.endsWith(".tmp")));
  rmSync(h.file("catalog.json"), { recursive: true });
  assert((await api("connection add", input)).ok);
  writeFileSync(h.file("locked"), "");
  assert.equal((await api("overview")).data.environments[0].connections[0].host, "localhost:27017");
  await h.error("CredentialStoreUnavailable", "databases");
});

test("catalog edits are observed, invalid catalogs stay intact, and selection errors list only known choices", async (t) => {
  const h = harness(t);
  const catalog = h.file("catalog.json");
  const save = (value: unknown) => writeFileSync(catalog, JSON.stringify(value), { mode: 0o600 });
  save({ schemaVersion: 4, uri });
  await h.error("CatalogInvalid", "connection", "list");
  await h.error("CatalogInvalid", "config", "set", "history", "false");
  assert.equal(JSON.parse(readFileSync(catalog, "utf8")).uri, uri);
  const pid = h.record().pid;
  const settings = { idleTimeoutMs: 10000, scriptTimeoutMs: 60000 };
  const connection = {
    provider: "mongodb",
    secretRef: "keyring:runnel/abc",
    knownDatabases: ["local", "db", "admin", "config"],
    refreshedAt: null,
  };
  const data = {
    schemaVersion: 3,
    settings,
    environments: { work: { connections: { primary: connection } } },
  };
  save(data);
  // A stored name is used as it is. Another one has to ask the connection first.
  await h.error("CredentialNotFound", "collections", "-d", "db");
  await h.error("CredentialNotFound", "collections", "-d", "unlisted");
  await h.error("CredentialNotFound", "collections");
  connection.knownDatabases.push("another");
  save(data);
  assert.match(await h.error("DatabaseRequired", "collections"), /Databases: "another", "db"\.$/);
  assert.equal(h.record().pid, pid);
  // Written by a later version of Runnel. No choice of database would help.
  connection.provider = "future";
  save(data);
  await h.error("ProviderUnsupported", "collections");
  await h.error("ProviderUnsupported", "collections", "-d", "db");
  assert.equal((await h.ok("history")).entries[0].connection, "primary");
  save({ ...data, environments: { ["__proto__"]: data.environments.work } });
  await h.error("CatalogInvalid", "connection", "list");
  save({ ...data, uri });
  await h.error("CatalogInvalid", "connection", "list");
  if (process.platform === "win32") return;
  rmSync(catalog);
  const other = join(h.dir, "other.json");
  writeFileSync(other, JSON.stringify(data), { mode: 0o600 });
  symlinkSync(other, catalog);
  await h.ok("config", "set", "theme", "dark");
  assert(lstatSync(catalog).isSymbolicLink());
  assert.equal(JSON.parse(readFileSync(other, "utf8")).settings.theme, "dark");
});

test("settings and append-only history survive restart, skip bad lines and compact past twice the limit", async (t) => {
  const h = harness(t);
  const history = h.file("history.jsonl");
  writeFileSync(
    history,
    [
      "{broken",
      JSON.stringify({ timestamp: uri, operation: "count", durationMs: 1 }),
      // The name `collections` had before 1.0.
      JSON.stringify({ timestamp: new Date().toISOString(), operation: "list", durationMs: 1 }),
      "",
    ].join("\n"),
    { mode: 0o600 }
  );
  await h.ok("config", "set", "history-limit", "10");
  assert.deepEqual(await h.ok("history"), { entries: [] });
  await h.error("EnvironmentRequired", "collections");
  const original = lstatSync(history).ino;
  await h.error("EnvironmentRequired", "count", "secret-collection");
  assert.equal(lstatSync(history).ino, original);
  await Promise.all(
    Array.from({ length: 17 }, () => h.error("EnvironmentRequired", "collections"))
  );
  await h.error("EnvironmentRequired", "run", "missing.mjs", "--args", JSON.stringify({ secret }));
  const { api } = await h.pair();
  await api("find", { collection: "browser" });
  const recent = await h.ok("history");
  assert.equal(recent.entries.length, 10);
  assert.equal(recent.entries[0].operation, "run");
  await h.ok("config", "set", "history", "false");
  await h.error("EnvironmentRequired", "aggregate", "data", "--pipeline", "[]");
  await h.ok("server", "stop");
  const saved = readFileSync(history, "utf8");
  assert(!saved.includes(secret));
  assert.equal(saved.trim().split("\n").length, 12);
  assert.deepEqual(await h.ok("history"), recent);
  assert.deepEqual(await h.ok("config", "get", "history"), { history: false });
});

test("unwritable history never fails a request or follows a link", {
  skip: process.platform === "win32",
}, async (t) => {
  const h = harness(t);
  const other = join(h.dir, "other");
  writeFileSync(other, "private", { mode: 0o600 });
  symlinkSync(other, h.file("history.jsonl"));
  await h.error("EnvironmentRequired", "collections");
  assert.equal((await h.ok("history")).entries.length, 1);
  await h.ok("server", "stop");
  assert.equal(readFileSync(other, "utf8"), "private");
});

test("a hand-edited catalog stays readable while the runtime and replacements stay private", {
  skip: !process.getuid,
}, async (t) => {
  const h = harness(t);
  chmodSync(h.home, 0o755);
  mkdirSync(h.file("server"), { mode: 0o755 });
  const path = h.file("catalog.json");
  writeFileSync(
    path,
    JSON.stringify({
      schemaVersion: 3,
      settings: { idleTimeoutMs: 12345, scriptTimeoutMs: 0 },
      environments: {},
    })
  );
  chmodSync(path, 0o644);
  linkSync(path, h.file("original"));
  assert.equal((await h.ok("config", "list"))["idle-timeout"], "12345ms");
  assert.equal(lstatSync(h.home).mode & 0o777, 0o755);
  assert.equal(lstatSync(h.file("server")).mode & 0o777, 0o700);
  await h.ok("config", "set", "theme", "dark");
  assert.equal(lstatSync(path).mode & 0o777, 0o600);
  assert.equal(lstatSync(h.file("original")).mode & 0o777, 0o644);
});

test("an address that cannot be saved is refused before anything is stored", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  const reply = await api("connection add", { ...input, uri: "mongodb://localhost " });
  assert.equal(reply.error.code, "ConnectionInvalid");
  const unknown = await api("connection add", { ...input, uri: `other://user:${secret}@host` });
  const { ConnectionInvalid: message } = ERRORS;
  assert.deepEqual(unknown, { ok: false, error: { code: "ConnectionInvalid", message } });
  assert(!existsSync(h.file("keyring.json")));
  assert.deepEqual(await h.ok("connection", "list"), { environments: [] });
  // A pasted connection string must not come back as a collection name.
  const { stdout } = await h.run("find", `x ${uri}`);
  assert.equal(JSON.parse(stdout).error.code, "InputInvalid");
  assert(!stdout.includes(secret));
});

test("a catalog from before 1.0 loads, and asking for its databases fills in its host", async (t) => {
  const h = harness(t);
  const { uri } = await mongod(t);
  writeFileSync(h.file("keyring.json"), JSON.stringify({ old: uri }));
  writeFileSync(
    h.file("catalog.json"),
    JSON.stringify({
      schemaVersion: 3,
      settings: { idleTimeoutMs: 1800000, scriptTimeoutMs: 2147483547 },
      environments: {
        work: {
          connections: {
            primary: {
              provider: "mongodb",
              secretRef: "keyring:runnel/old",
              knownDatabases: [],
              refreshedAt: null,
            },
          },
        },
      },
    })
  );
  const { api } = await h.pair();
  const host = async () => (await api("overview")).data.environments[0].connections[0].host;
  assert.equal(await host(), null);
  await h.ok("databases");
  assert.match(await host(), /^127\.0\.0\.1:\d+$/);
});
