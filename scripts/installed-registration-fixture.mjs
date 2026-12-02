// Copied into a temporary installed consumer by pack-check. Only fake vault/provider objects.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";

const base = new URL("./node_modules/@abijith-suresh/runnel/dist/", import.meta.url);
const { addConnection } = await import(new URL("registration.js", base));
const { credentialStore } = await import(new URL("secrets.js", base));
const { createServerOperations } = await import(new URL("server-operations.js", base));
const { workerOperations } = await import(new URL("worker-operations.js", base));
const { readCatalog } = await import(new URL("catalog.js", base));
const { inspectConnection, replaceConnectionCredential } = await import(
  new URL("management.js", base)
);
const directory = fileURLToPath(new URL("./fake-setup-catalog", import.meta.url));
const stored = new Map();
const secrets = credentialStore(async (id) => ({
  setPassword: async (value) => {
    stored.set(id, value);
  },
  getPassword: async () => stored.get(id),
  deleteCredential: async () => stored.delete(id),
}));
for (const [connection, database] of [
  [undefined, "accounts"],
  ["reporting", "reports"],
]) {
  let asked = 0;
  const result = await addConnection(
    directory,
    "local",
    connection,
    {
      color: false,
      ask: async (_label, options) => {
        asked++;
        assert.equal(options.hidden, true);
        return `mongodb://synthetic:private-fixture@host.invalid/${database}?authSource=auth`;
      },
      write() {},
      progress() {
        throw new Error("Registration must not inspect MongoDB");
      },
    },
    secrets
  );
  assert(result.ok);
  assert.equal(asked, 1);
}
assert(!existsSync(join(directory, "daemon")));
assert(!readFileSync(join(directory, "catalog.json"), "utf8").includes("private-fixture"));
const cli = (args) => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("cli.js", base)), ...args], {
    cwd: fileURLToPath(new URL(".", import.meta.url)),
    env: { ...process.env, RUNNEL_HOME: directory },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout).data;
};
assert.equal(cli(["ls"]).environments[0].connections[0].name, "primary");
assert.deepEqual(cli(["ls"]).environments[0].connections[0].knownDatabases, []);
const settingsResult = cli([
  "settings",
  "set",
  "--idle-timeout-ms",
  "1000",
  "--pool-idle-timeout-ms",
  "2000",
  "--script-timeout-ms",
  "45000",
  "--history-enabled",
  "false",
]);
assert.deepEqual(settingsResult.settings, {
  idleTimeoutMs: 1000,
  poolIdleTimeoutMs: 2000,
  scriptTimeoutMs: 45000,
  historyEnabled: false,
  historyLimit: 1000,
  theme: "system",
});
const configuration = cli(["config"]);
assert.equal(configuration.settings.scriptTimeoutMs, 45000);
assert.equal(configuration.environments[0].connections[0].name, "primary");
assert.doesNotMatch(JSON.stringify(configuration), /private-fixture|secretRef|keyring:/);
assert(!existsSync(join(directory, "daemon")));
if (process.platform === "win32") {
  // Exercise npm's actual .cmd shim through native PowerShell from outside the
  // consumer and source tree. Static commands only; credentials remain fake.
  const launcher = fileURLToPath(new URL("./node_modules/.bin/runnel.cmd", import.meta.url));
  for (const command of [
    "help add",
    "ls",
    "config",
    "settings set --idle-timeout-ms 1000 --script-timeout-ms 45000 --history-enabled false",
  ]) {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `& $env:RUNNEL_INSTALLED_LAUNCHER ${command}; exit $LASTEXITCODE`,
      ],
      {
        cwd: tmpdir(),
        env: { ...process.env, RUNNEL_HOME: directory, RUNNEL_INSTALLED_LAUNCHER: launcher },
        encoding: "utf8",
        timeout: 15000,
        windowsHide: true,
      }
    );
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stderr, "");
    if (command === "help add") assert.match(result.stdout, /hidden interactive prompt/);
    else if (command === "ls")
      assert.equal(JSON.parse(result.stdout).data.environments[0].connections[0].name, "primary");
    else assert.equal(JSON.parse(result.stdout).data.settings.scriptTimeoutMs, 45000);
    assert.doesNotMatch(result.stdout, /private-fixture|keyring:|secretRef/);
  }
}
const acquired = [];
const operations = workerOperations(
  directory,
  {
    database: async (...args) => {
      acquired.push(args);
      return {
        databaseName: args[2],
        command: async (command, options) => {
          assert.deepEqual(command, { ping: 1 });
          assert.deepEqual(options, { timeoutMS: 10000 });
        },
        admin: () => ({
          listDatabases: async () => ({
            databases: args[0].includes("reporting")
              ? [{ name: "reports" }]
              : [{ name: "accounts" }, { name: "physical" }],
          }),
        }),
        listCollections: () => ({ async *[Symbol.asyncIterator]() {}, close: async () => {} }),
      };
    },
    close: async () => {},
  },
  secrets
);
const scripts = createServerOperations(directory, async () => operations);
try {
  const execute = (_directory, request) => {
    assert.doesNotMatch(JSON.stringify(request), /private-fixture|secretRef|keyring:|mongodb:/);
    return operations.execute(request);
  };
  assert(
    (
      await inspectConnection(
        directory,
        { env: "local", connection: "primary" },
        false,
        undefined,
        execute
      )
    ).ok
  );
  assert.deepEqual(
    await inspectConnection(
      directory,
      { env: "local", connection: "primary" },
      true,
      undefined,
      execute
    ),
    {
      ok: true,
      data: { databases: ["accounts", "physical"], truncated: false },
    }
  );
  assert(
    (
      await inspectConnection(
        directory,
        { env: "local", connection: "reporting" },
        true,
        undefined,
        execute
      )
    ).ok
  );
  const initial = await operations.execute({
    operation: "list",
    env: "local",
    connection: "primary",
    db: "accounts",
  });
  assert(initial.ok && initial.data.db === "accounts");
  const next = await operations.execute({
    operation: "list",
    env: "local",
    connection: "reporting",
    db: "unregistered",
  });
  assert(!next.ok && next.error.code === "DatabaseNotFound");
  const reporting = await operations.execute({
    operation: "list",
    env: "local",
    connection: "reporting",
    db: "reports",
  });
  assert(reporting.ok && reporting.data.db === "reports");
  assert.equal(acquired.at(-1)[0], JSON.stringify(["local", "reporting"]));
  const entry = fileURLToPath(new URL("./fake-connect.mjs", import.meta.url));
  writeFileSync(
    entry,
    `export default async ({db,connect}) => ({
    primary: (await connect({env:'local',connection:'primary',db:'physical'})).databaseName,
    current: db.databaseName
  });\n`
  );
  const script = await scripts.execute({
    operation: "run",
    path: entry,
    env: "local",
    connection: "reporting",
    db: "reports",
    timeoutMs: 5000,
  });
  assert(script.ok);
  assert.deepEqual(script.data.value, { primary: "physical", current: "reports" });
  const beforeRotation = cli(["config"]).environments[0].connections[0];
  const rotated = await replaceConnectionCredential(
    directory,
    {
      env: "local",
      connection: "primary",
      uri: "mongodb://replacement-private-fixture.invalid/new_accounts",
    },
    { secrets, inspect: async () => ({ ok: true }) }
  );
  assert.deepEqual(rotated, { ok: true, data: { env: "local", connection: "primary" } });
  assert.deepEqual(cli(["config"]).environments[0].connections[0], {
    ...beforeRotation,
    refreshedAt: null,
  });
  assert.equal(stored.size, 2);
  const current = await Effect.runPromise(readCatalog(directory));
  for (const schemaVersion of [1, 2]) {
    const legacy = JSON.stringify({ ...current, schemaVersion });
    writeFileSync(join(directory, "catalog.json"), legacy);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("cli.js", base)), "ls"], {
      env: { ...process.env, RUNNEL_HOME: directory },
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error.message, /set up again/);
    assert.equal(readFileSync(join(directory, "catalog.json"), "utf8"), legacy);
  }
} finally {
  await scripts.stop();
  await operations.close();
  const stop = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("cli.js", base)), "server", "stop"],
    {
      env: { ...process.env, RUNNEL_HOME: directory },
      encoding: "utf8",
      timeout: 10000,
    }
  );
  assert.equal(stop.status, 0, stop.stderr);
}
