import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { installLocal, packageDirectory, packageName, readManifest } from "./local-install.mjs";
import { runNpm as invokeNpm, parseNpmPackOutput } from "./npm-command.mjs";

// Run after `npm run build`; this check packs with lifecycle scripts disabled.
const root = process.cwd();
const [mode, packedTarball, ...extra] = process.argv.slice(2);
const integration = mode === "--mongodb";
assert(
  mode === undefined ||
    (integration && packedTarball === undefined) ||
    (mode === "--tarball" && packedTarball && isAbsolute(packedTarball) && extra.length === 0),
  "Use --mongodb or --tarball /absolute/path/to/package.tgz"
);
if (integration)
  assert(
    /^[1-9][0-9]{0,4}$/.test(process.env.RUNNEL_TEST_MONGODB_PORT ?? "") &&
      Number(process.env.RUNNEL_TEST_MONGODB_PORT) <= 65535,
    "Set RUNNEL_TEST_MONGODB_PORT to a local test MongoDB port. The check creates synthetic databases."
  );
const manifest = readManifest(root);
assert.equal(manifest.name, packageName);
assert(!manifest.private && manifest.publishConfig?.access === "public", "CLI must be public");
assert(
  !Object.keys(manifest.dependencies ?? {}).some((name) => name.startsWith("@abijith-suresh/")),
  "The CLI must not depend on other Runnel packages"
);
const temporary = mkdtempSync(join(tmpdir(), "runnel-pack-"));
const runNpm = (args, cwd = root) =>
  invokeNpm(args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
try {
  const destinations = [
    manifest.main,
    manifest.types,
    ...Object.values(manifest.exports["."]),
    ...Object.values(manifest.bin),
  ];
  const packSource = packedTarball ? [packedTarball] : ["--workspace", packageName];
  const [dry] = parseNpmPackOutput(
    runNpm(["pack", "--dry-run", "--json", "--ignore-scripts", ...packSource])
  );
  assert.equal(dry.name, packageName);
  const files = new Set(dry.files.map((file) => file.path));
  for (const destination of destinations) {
    assert(
      files.has(destination.replace(/^\.\//, "")),
      `Packed destination missing: ${destination}`
    );
    assert(
      existsSync(resolve(packageDirectory, destination)),
      `Build output missing: ${destination}. Run npm run build first.`
    );
  }
  assert(files.has("LICENSE") && files.has("README.md"), "License and README must be packed");
  assert(
    !dry.files.some((file) => file.path.startsWith("src/") || file.path.endsWith(".tsbuildinfo")),
    "Source and build cache must not enter the package"
  );
  assert(files.has("skills/runnel/SKILL.md"), "CLI agent skill must be packed");
  assert(files.has("dist/agent-help.js"), "CLI offline guide accessor must be packed");
  assert(files.has("dist/providers/mongodb/pool.js"), "Internal provider modules must be packed");
  assert(files.has("dist/ui/index.html"), "CLI static manager document must be packed");
  assert(
    [...files].some((file) => /^dist\/ui\/assets\/.+\.js$/.test(file)),
    "CLI compiled browser bundle must be packed"
  );
  assert(
    [...files].some((file) => /^dist\/ui\/assets\/.+\.woff2$/.test(file)),
    "CLI manager fonts must be bundled offline"
  );
  // The private UI kit is compiled into dist/ui; nothing in the package may import it.
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"])
    assert(
      !Object.keys(manifest[field] ?? {}).some((name) => name.startsWith("@runnel/")),
      `The CLI must not list a private @runnel package in ${field}`
    );
  const uiScripts = [...files].filter((file) => /^dist\/ui\/assets\/.+\.js$/.test(file));
  for (const file of [...files].filter((name) => /\.(?:js|mjs|cjs|d\.ts)$/.test(name)))
    assert(
      !/["'`]@runnel\//.test(readFileSync(resolve(packageDirectory, file), "utf8")),
      `${file} imports a private @runnel package`
    );
  const uiGzipBytes = uiScripts.reduce(
    (total, file) => total + gzipSync(readFileSync(resolve(packageDirectory, file))).length,
    0
  );
  process.stdout.write(`UI JavaScript: ${(uiGzipBytes / 1024).toFixed(1)} KiB gzipped\n`);
  assert(uiGzipBytes < 120 * 1024, "The UI's gzipped JavaScript must stay near 100 KiB");
  assert(
    readFileSync(resolve(packageDirectory, manifest.bin.runnel), "utf8").startsWith(
      "#!/usr/bin/env node\n"
    ),
    "CLI executable needs its shebang"
  );
  // Exercise the same persistent installer users run, including shell punctuation in its path.
  const consumer = join(
    temporary,
    process.platform === "win32" ? "consumer install #local" : "consumer install # % &"
  );
  installLocal(root, consumer, packedTarball);
  // Retained tarballs and lockfile must support rebuilding the local install without a registry release.
  runNpm(["ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"], consumer);
  const imports = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "await import('@abijith-suresh/runnel'); await import('effect'); await import('mongodb'); await import('@napi-rs/keyring'); await import('proper-lockfile');",
    ],
    { cwd: consumer, encoding: "utf8" }
  );
  assert.equal(imports.status, 0, imports.stderr);
  const installedPackage = join(consumer, "node_modules", packageName);
  const installedManifest = JSON.parse(
    readFileSync(join(installedPackage, "package.json"), "utf8")
  );
  assert.deepEqual(installedManifest.engines, { node: ">=24.19.0" });
  const executable = join(installedPackage, "dist/cli.js");
  const registrationFixture = join(consumer, "installed-registration-fixture.mjs");
  writeFileSync(
    registrationFixture,
    readFileSync(new URL("./installed-registration-fixture.mjs", import.meta.url))
  );
  execFileSync(process.execPath, [registrationFixture], {
    cwd: consumer,
    stdio: "inherit",
    timeout: 30000,
  });
  const uiFixture = join(consumer, "installed-ui-fixture.mjs");
  writeFileSync(uiFixture, readFileSync(new URL("./installed-ui-fixture.mjs", import.meta.url)));
  execFileSync(process.execPath, [uiFixture], {
    cwd: consumer,
    stdio: "inherit",
    timeout: 45000,
    windowsHide: true,
    env: { ...process.env, RUNNEL_HOME: join(consumer, "fake-ui-catalog") },
  });
  const lifecycle = join(consumer, "installed-server-lifecycle.mjs");
  writeFileSync(
    lifecycle,
    readFileSync(new URL("./installed-server-lifecycle.mjs", import.meta.url))
  );
  execFileSync(process.execPath, [lifecycle], {
    cwd: consumer,
    stdio: "inherit",
    timeout: 120000,
    windowsHide: true,
  });
  const offline = (args) =>
    spawnSync(process.execPath, [executable, ...args], {
      cwd: temporary,
      encoding: "utf8",
      env: { ...process.env, RUNNEL_HOME: "invalid-relative-catalog" },
      timeout: 10000,
    });
  const skillPath = offline(["skill", "path"]);
  assert.equal(skillPath.status, 0, skillPath.stderr);
  assert.equal(skillPath.stderr, "");
  const path = skillPath.stdout.trim();
  assert(isAbsolute(path));
  assert.equal(
    relative(realpathSync(consumer), path).replaceAll("\\", "/"),
    "node_modules/@abijith-suresh/runnel/skills/runnel/SKILL.md"
  );
  const skillText = readFileSync(path, "utf8");
  const printedSkill = offline(["skill", "print"]);
  assert.equal(printedSkill.status, 0, printedSkill.stderr);
  assert.equal(printedSkill.stderr, "");
  assert.equal(printedSkill.stdout, skillText);
  const guide = offline(["guide", "scripts"]);
  assert.equal(guide.status, 0, guide.stderr);
  assert.equal(guide.stderr, "");
  assert.match(guide.stdout, /^## Scripts\r?\n/);
  assert(skillText.includes(guide.stdout.trimEnd()));
  if (process.platform === "win32") {
    // Windows installed-package smoke: the real pinned Skills CLI installs and
    // removes the skill against a temp HOME (non-interactive via the stored
    // codex agent), and one update check runs against a stubbed npm.
    const smokeHome = join(temporary, "skill-smoke-home");
    const smokeConfig = join(temporary, "skill-smoke-config");
    mkdirSync(smokeHome, { recursive: true });
    mkdirSync(smokeConfig, { recursive: true });
    writeFileSync(
      join(smokeConfig, "preferences.json"),
      JSON.stringify({
        skill: {
          choice: "declined",
          version: manifest.version,
          at: new Date().toISOString(),
          agents: ["codex"],
        },
      })
    );
    const smokeEnv = {
      ...process.env,
      HOME: smokeHome,
      USERPROFILE: smokeHome,
      RUNNEL_HOME: smokeConfig,
    };
    const smokeCli = (args) =>
      spawnSync(process.execPath, [executable, ...args], {
        cwd: temporary,
        env: smokeEnv,
        encoding: "utf8",
        timeout: 180000,
      });
    const smokeInstall = smokeCli(["skill", "install"]);
    assert.equal(smokeInstall.status, 0, smokeInstall.stdout + smokeInstall.stderr);
    const smokeStatus = smokeCli(["skill", "status", "--json"]);
    assert.equal(smokeStatus.status, 0, smokeStatus.stdout + smokeStatus.stderr);
    const smokeData = JSON.parse(smokeStatus.stdout);
    assert.equal(smokeData.installed, true);
    // The seeded codex pick was replayed, but the lock field did not change
    // during this run, so no agents are recorded (see skill status semantics).
    assert.deepEqual(smokeData.agents, []);
    const smokeRemove = smokeCli(["skill", "remove"]);
    assert.equal(smokeRemove.status, 0, smokeRemove.stdout + smokeRemove.stderr);
    assert.equal(JSON.parse(smokeCli(["skill", "status", "--json"]).stdout).installed, false);

    const stubDir = join(temporary, "update-stub-bin");
    mkdirSync(stubDir, { recursive: true });
    writeFileSync(
      join(stubDir, "npm-stub.mjs"),
      [
        "const args = process.argv.slice(2);",
        'if (args[0] === "view") { process.stdout.write("9.9.9\\n"); process.exit(0); }',
        'if (args[0] === "root") { process.stdout.write(process.env.FAKE_GLOBAL_ROOT + "\\n"); process.exit(0); }',
        "process.exit(1);",
        "",
      ].join("\n")
    );
    writeFileSync(
      join(stubDir, "npm.cmd"),
      `@echo off\r\n"${process.execPath}" "${join(stubDir, "npm-stub.mjs")}" %*\r\n`
    );
    const stubPath = `${stubDir}${delimiter}${process.env.PATH ?? ""}`;
    const updateCheck = spawnSync(process.execPath, [executable, "update", "--check", "--json"], {
      cwd: temporary,
      env: {
        ...smokeEnv,
        PATH: stubPath,
        Path: stubPath,
        FAKE_GLOBAL_ROOT: join(temporary, "smoke-global"),
      },
      encoding: "utf8",
      timeout: 60000,
    });
    assert.equal(updateCheck.status, 0, updateCheck.stdout + updateCheck.stderr);
    const updateData = JSON.parse(updateCheck.stdout);
    assert.equal(updateData.to, "9.9.9");
    assert.equal(updateData.updateAvailable, true);
  }
  const cli = offline(["--help"]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, "");
  assert.match(cli.stdout, /^Runnel\r?\n/);
  const discovery = spawnSync(process.execPath, [executable, "ls"], {
    cwd: consumer,
    env: { ...process.env, RUNNEL_HOME: join(temporary, "empty-catalog") },
    encoding: "utf8",
  });
  assert.equal(discovery.status, 0, discovery.stderr);
  assert.equal(discovery.stderr, "");
  assert.deepEqual(JSON.parse(discovery.stdout), { ok: true, data: { environments: [] } });
  const noninteractiveAdd = spawnSync(process.execPath, [executable, "add", "local"], {
    cwd: consumer,
    encoding: "utf8",
  });
  assert.equal(noninteractiveAdd.status, 1);
  assert.equal(noninteractiveAdd.stderr, "");
  assert.equal(JSON.parse(noninteractiveAdd.stdout).error.code, "PromptTerminalRequired");
  const daemonHome = join(temporary, "pack-daemon");
  const daemonCli = (args) =>
    spawnSync(process.execPath, [executable, ...args], {
      cwd: consumer,
      env: { ...process.env, RUNNEL_HOME: daemonHome },
      encoding: "utf8",
      timeout: 30000,
    });
  try {
    const absent = daemonCli(["server", "status"]);
    assert.equal(absent.status, 0, absent.stderr);
    assert.deepEqual(JSON.parse(absent.stdout), { ok: true, data: { running: false } });
    const target = daemonCli(["list", "-e", "unknown", "-c", "primary", "-d", "accounts"]);
    assert.equal(target.status, 1, target.stderr);
    assert.equal(JSON.parse(target.stdout).error.code, "EnvironmentNotFound");
    writeFileSync(join(consumer, "packed-script.mjs"), "export default async () => true;\n");
    for (const args of [
      ["find", "users", "-e", "unknown", "-c", "primary", "-d", "accounts", "--filter", "{}"],
      [
        "export",
        "users",
        "-e",
        "unknown",
        "-c",
        "primary",
        "-d",
        "accounts",
        "--output",
        "packed-users.ejson",
      ],
      [
        "run",
        "packed-script.mjs",
        "-e",
        "unknown",
        "-c",
        "primary",
        "-d",
        "accounts",
        "--args",
        "{}",
        "--timeout",
        "0",
      ],
    ]) {
      const query = daemonCli(args);
      assert.equal(query.status, 1, query.stderr);
      assert.equal(JSON.parse(query.stdout).error.code, "EnvironmentNotFound");
    }
    const history = daemonCli(["history"]);
    assert.equal(history.status, 0, history.stderr);
    assert.deepEqual(JSON.parse(history.stdout).data.entries, []);
    assert(!existsSync(join(daemonHome, "daemon")));
    mkdirSync(daemonHome);
    writeFileSync(
      join(daemonHome, "catalog.json"),
      JSON.stringify({
        schemaVersion: 3,
        settings: { idleTimeoutMs: 0, scriptTimeoutMs: 300000, historyEnabled: false },
        environments: {
          local: {
            connections: {
              primary: {
                // A valid target reaches the server without accessing a real vault or database.
                provider: "pack_fixture",
                secretRef: "keyring:runnel/pack-fixture",
                knownDatabases: ["accounts"],
                refreshedAt: new Date().toISOString(),
              },
            },
          },
        },
      })
    );
    const valid = daemonCli(["list", "-e", "local", "-c", "primary", "-d", "accounts"]);
    assert.equal(valid.status, 1, valid.stdout + valid.stderr);
    assert.equal(JSON.parse(valid.stdout).error.code, "ProviderUnsupported");
    const status = daemonCli(["server", "status"]);
    assert.equal(status.status, 0, status.stderr);
    const running = JSON.parse(status.stdout);
    assert.equal(running.data.running, true);
    assert.equal(running.data.version, manifest.version);
    assert.equal(running.data.protocol, 2);
    const reset = daemonCli(["server", "reset"]);
    assert.equal(reset.status, 0, reset.stderr);
    assert.deepEqual(JSON.parse(reset.stdout), { ok: true, data: { reset: true } });
  } finally {
    const stop = daemonCli(["server", "stop"]);
    assert.equal(stop.status, 0, stop.stderr);
  }
  process.stdout.write(
    "npm pack dry run, isolated tarball install, imports, and installed CLI/daemon checks passed\n"
  );
  if (integration)
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL("./check-local-mongodb.mjs", import.meta.url)), consumer],
      { stdio: "inherit", timeout: 180000 }
    );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
