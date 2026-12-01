import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { catalogDirectory, decodeCatalog, emptyCatalog, readCatalog } from "../dist/catalog.js";

const executable = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const fixture = () => ({
  ...emptyCatalog(),
  environments: {
    work: {
      defaultConnection: "primary",
      connections: {
        primary: {
          provider: "mongodb",
          secretRef: "keyring:runnel/fixture-01",
          defaultDatabase: "fixture_accounts",
          refreshedAt: null,
          knownDatabases: ["cached"],
        },
      },
    },
    empty: { connections: {} },
  },
});
const decode = (value: unknown) => Effect.runPromise(decodeCatalog(value).pipe(Effect.result));

test("catalog validation rejects unknown fields, secrets, names, and credential references", async () => {
  const env = fixture().environments.work;
  const invalid = [
    null,
    {},
    [],
    { ...fixture(), schemaVersion: 9 },
    { ...fixture(), uri: "mongodb://sensitive.invalid" },
    { ...fixture(), settings: { idleTimeoutMs: -1, scriptTimeoutMs: 300000 } },
    { ...fixture(), settings: { idleTimeoutMs: 1.5, scriptTimeoutMs: 300000 } },
    { ...fixture(), settings: { idleTimeoutMs: 300000, scriptTimeoutMs: 2147483648 } },
    { ...fixture(), environments: { "bad name": env } },
    { ...fixture(), environments: { constructor: env } },
    {
      ...fixture(),
      environments: {
        work: {
          ...env,
          connections: {
            primary: { provider: "bad name", secretRef: "keyring:runnel/fixture-01" },
          },
        },
      },
    },
    {
      ...fixture(),
      environments: {
        work: {
          ...env,
          connections: {
            primary: { provider: "mongodb", secretRef: "mongodb://sensitive.invalid" },
          },
        },
      },
    },
    {
      ...fixture(),
      environments: {
        work: {
          ...env,
          connections: {
            primary: { ...env.connections.primary, uri: "mongodb://sensitive.invalid" },
          },
        },
      },
    },
    {
      ...fixture(),
      environments: {
        work: { ...env, databases: { accounts: { connection: "missing", database: "fixture" } } },
      },
    },
    {
      ...fixture(),
      environments: {
        work: {
          ...env,
          databases: {
            accounts: { connection: "primary", database: "mongodb://sensitive.invalid" },
          },
        },
      },
    },
    JSON.parse(
      '{"schemaVersion":3,"settings":{"idleTimeoutMs":1,"scriptTimeoutMs":1},"environments":{"__proto__":{"connections":{}}}}'
    ),
  ];
  for (const input of invalid) {
    const result = await decode(input);
    assert(Result.isFailure(result), JSON.stringify(input));
    assert.equal(result.failure.code, "CatalogInvalid");
    assert.doesNotMatch(JSON.stringify(result.failure), /sensitive|mongodb:\/\//);
  }
});

test("physical database names obey cross-platform restrictions and UTF-8 byte limits", async () => {
  for (const database of [
    "bad name",
    " ",
    "bad\tname",
    "bad:name",
    "bad*name",
    "x".repeat(64),
    "é".repeat(32),
  ]) {
    const input = fixture();
    input.environments.work.connections.primary.defaultDatabase = database;
    const result = await decode(input);
    assert(Result.isFailure(result), database);
    assert.equal(result.failure.code, "CatalogInvalid");
  }
  for (const database of ["x".repeat(63), "é".repeat(31)]) {
    const input = fixture();
    input.environments.work.connections.primary.defaultDatabase = database;
    assert(Result.isSuccess(await decode(input)), database);
  }
});

test("configuration location is user-wide and supports platform-specific roots and absolute override", () => {
  const home = join(tmpdir(), "example-home");
  const base = join(tmpdir(), "example-config");
  assert.equal(catalogDirectory({}, "linux", home), join(home, ".config", "runnel"));
  assert.equal(catalogDirectory({ XDG_CONFIG_HOME: base }, "linux", home), join(base, "runnel"));
  assert.equal(catalogDirectory({}, "win32", home), join(home, "AppData", "Roaming", "runnel"));
  assert.equal(catalogDirectory({ APPDATA: base }, "win32", home), join(base, "runnel"));
  assert.equal(catalogDirectory({ RUNNEL_HOME: base }, "linux", home), base);
  for (const environment of [
    { RUNNEL_HOME: "relative" },
    { RUNNEL_HOME: "" },
    { XDG_CONFIG_HOME: "relative" },
  ]) {
    assert.throws(() => catalogDirectory(environment, "linux", home));
  }
});

test("missing catalogs are empty and do not create files", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-missing-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const missing = join(directory, "missing");
  assert.deepEqual(await Effect.runPromise(readCatalog(missing)), emptyCatalog());
  assert.equal(existsSync(missing), false);
});

test("catalog reads reject malformed UTF-8 before schema validation can accept replacement characters", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-invalid-utf8-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const template = Buffer.from(JSON.stringify(fixture()));
  const databaseOffset = template.indexOf("fixture_accounts");
  for (const bytes of [[0xff], [0xe2, 0x82]]) {
    const content = Buffer.concat([
      template.subarray(0, databaseOffset),
      Buffer.from("private_"),
      Buffer.from(bytes),
      template.subarray(databaseOffset + Buffer.byteLength("fixture_accounts")),
    ]);
    // Lossy decoding produces a valid schema but silently changes the database name.
    assert(Result.isSuccess(await decode(JSON.parse(content.toString("utf8")))));
    writeFileSync(join(directory, "catalog.json"), content);
    const result = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
    assert(Result.isFailure(result), Buffer.from(bytes).toString("hex"));
    assert.equal(result.failure.code, "CatalogInvalid");
    assert.doesNotMatch(JSON.stringify(result.failure), /private_|\ufffd/);
  }
});

test("catalog reads preserve valid multibyte names and literal replacement characters", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-valid-utf8-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const database of ["fixture_東京é😀", "fixture_\ufffd"]) {
    const input = fixture();
    input.environments.work.connections.primary.defaultDatabase = database;
    writeFileSync(join(directory, "catalog.json"), JSON.stringify(input));
    assert.deepEqual(await Effect.runPromise(readCatalog(directory)), input);
  }
});

test("catalog reads fail safely on malformed, oversized, and unreadable files", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-invalid-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "catalog.json");
  for (const content of [
    "{private-secret",
    " ".repeat(1024 * 1024 + 1),
    JSON.stringify({ ...fixture(), schemaVersion: 9 }),
  ]) {
    writeFileSync(path, content);
    const result = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
    assert(Result.isFailure(result));
    assert.equal(result.failure.code, "CatalogInvalid");
    assert.doesNotMatch(JSON.stringify(result.failure), /private-secret/);
  }
  rmSync(path);
  mkdirSync(path);
  const result = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
  assert(Result.isFailure(result));
  assert.equal(result.failure.code, "CatalogInvalid");
});

test("a FIFO catalog fails without waiting for a writer", {
  skip: process.platform === "win32",
}, (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-fifo-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync("mkfifo", [join(directory, "catalog.json")]);
  const result = spawnSync(process.execPath, [executable, "ls"], {
    env: { ...process.env, RUNNEL_HOME: directory },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.equal(JSON.parse(result.stdout).error.code, "CatalogInvalid");
});

test("offline CLI discovery lists sorted names and mappings without secret references", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-discovery-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "catalog.json"), JSON.stringify(fixture()));
  const run = (args: string[]) =>
    spawnSync(process.execPath, [executable, ...args], {
      cwd: tmpdir(),
      env: { ...process.env, RUNNEL_HOME: directory },
      encoding: "utf8",
      timeout: 5000,
    });
  const result = run(["ls"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    data: {
      environments: [
        { name: "empty", connections: [] },
        {
          name: "work",
          defaultConnection: "primary",
          connections: [
            {
              name: "primary",
              provider: "mongodb",
              defaultDatabase: "fixture_accounts",
              refreshedAt: null,
              knownDatabases: ["cached"],
            },
          ],
        },
      ],
    },
  });
  assert.doesNotMatch(result.stdout, /keyring|secretRef|fixture-01/);
  assert(!existsSync(join(directory, "daemon")));
});

test("offline CLI reports catalog failures without reflecting their contents", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-error-envelope-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "catalog.json"), '{"uri":"mongodb://private-secret.invalid"}');
  const result = spawnSync(process.execPath, [executable, "ls"], {
    env: { ...process.env, RUNNEL_HOME: directory },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).error.code, "CatalogInvalid");
  assert.doesNotMatch(result.stdout + result.stderr, /private-secret|mongodb:\/\//);
});

test("CLI refuses to read or write v1 and v2 catalogs and leaves their bytes intact", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-legacy-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "catalog.json");
  for (const schemaVersion of [1, 2]) {
    const before = JSON.stringify({
      schemaVersion,
      environments: { private: { connections: {}, databases: {} } },
    });
    writeFileSync(path, before);
    for (const args of [
      ["ls"],
      ["ls", "--refresh"],
      ["add", "work"],
      ["settings", "set", "--history-enabled", "false"],
      ["list", "-e", "work"],
    ]) {
      const result = spawnSync(process.execPath, [executable, ...args], {
        env: { ...process.env, RUNNEL_HOME: directory },
        encoding: "utf8",
        timeout: 5000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr, "");
      const envelope = JSON.parse(result.stdout);
      assert.equal(envelope.error.code, "CatalogSetupRequired");
      assert.match(envelope.error.message, /set up again/);
      assert.equal(readFileSync(path, "utf8"), before);
      assert(!existsSync(join(directory, "daemon")));
    }
  }
});

test("catalog validates default references and database metadata", async () => {
  for (const environment of [
    { ...fixture().environments.work, defaultConnection: "missing" },
    { ...fixture().environments.work, defaultConnection: "constructor" },
    {
      ...fixture().environments.work,
      connections: {
        primary: {
          provider: "mongodb",
          secretRef: "keyring:runnel/fixture-01",
          defaultDatabase: "bad.name",
          refreshedAt: null,
          knownDatabases: [],
        },
      },
    },
  ]) {
    const result = await decode({ ...fixture(), environments: { work: environment } });
    assert(Result.isFailure(result) && result.failure.code === "CatalogInvalid");
  }
});
