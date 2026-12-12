// Copied into a temporary installed consumer by pack-check. Registers through the
// installed package with a fake vault, then reads it back through the installed CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const base = new URL("./node_modules/@abijith-suresh/runnel/dist/", import.meta.url);
const { addConnection } = await import(new URL("registration.js", base));
const { credentialStore } = await import(new URL("secrets.js", base));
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
assert(!existsSync(join(directory, "daemon")));
