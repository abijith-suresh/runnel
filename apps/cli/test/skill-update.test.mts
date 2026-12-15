import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SKILLS_CLI_TIMEOUT_MS,
  SKILLS_CLI_VERSION,
  executableInvocation,
  getSkillStatus,
  installSkill,
  maybePromptForSkillInstall,
  readLastSelectedAgents,
  readSkillPreference,
  runInvocationCapture,
  shouldPromptForSkillInstall,
  skillCopyMatchesBundled,
  skillInstallArgs,
  skillLockPath,
  skillRemoveArgs,
  windowsNpmScriptPath,
  writeSkillPreference,
} from "../dist/skill.js";
import {
  NPM_INSTALL_TIMEOUT_MS,
  NPM_VIEW_TIMEOUT_MS,
  VERIFY_TIMEOUT_MS,
  assessUpdateTarget,
  channelDistTag,
  compareVersions,
  inferUpdateChannel,
  isGlobalNpmInstall,
  isPlaceholderVersion,
  runUpdate,
  updateEntryInvocation,
} from "../dist/update.js";

const executable = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const manifestVersion = (
  JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
    version: string;
  }
).version;

const npmStub = `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const args = process.argv.slice(2);
appendFileSync(process.env.RUNNEL_STUB_LOG, "npm " + JSON.stringify(args) + "\\n");
const root = process.env.FAKE_GLOBAL_ROOT;
if (args[0] === "view") {
  if (process.env.FAKE_NPM_VIEW_FAIL) process.exit(1);
  const spec = args[1];
  const tag = spec.slice(spec.lastIndexOf("@") + 1);
  process.stdout.write((tag === "dev" ? process.env.FAKE_DEV_VERSION : process.env.FAKE_LATEST_VERSION) + "\\n");
  process.exit(0);
}
if (args[0] === "root") {
  process.stdout.write(root + "\\n");
  process.exit(0);
}
if (args[0] === "install") {
  process.stdout.write("npm-install-noise\\n");
  if (process.env.FAKE_NPM_INSTALL_FAIL) process.exit(1);
  const spec = args[args.length - 1];
  const baked = spec.slice(spec.lastIndexOf("@") + 1);
  const pkg = join(root, "@abijith-suresh", "runnel");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@abijith-suresh/runnel", version: baked, type: "module", bin: { runnel: "dist/cli.js" } }));
  writeFileSync(join(pkg, "dist", "cli.js"), [
    'import { appendFileSync } from "node:fs";',
    'appendFileSync(process.env.RUNNEL_STUB_LOG, "binary " + JSON.stringify(process.argv.slice(2)) + "\\\\n");',
    'if (process.argv[2] === "skill") process.exit(Number(process.env.FAKE_BINARY_SKILL_EXIT || 0));',
    "process.stdout.write((process.env.FAKE_INSTALLED_VERSION || " + JSON.stringify(baked) + ') + "\\\\n");',
    "",
  ].join("\\n"));
  const shimDir = join(dirname(root), "bin");
  mkdirSync(shimDir, { recursive: true });
  if (process.platform === "win32") {
    // Real npm layout on Windows: the shim sits at the prefix root, not in bin/.
    writeFileSync(join(dirname(root), "runnel.cmd"), '@echo off\\r\\n"' + process.execPath + '" "' + join(pkg, "dist", "cli.js") + '" %*\\r\\n');
  } else {
    writeFileSync(join(shimDir, "runnel"), [
      "#!/bin/sh",
      "printf 'shim %s\\\\n' \\"$*\\" >> \\"" + process.env.RUNNEL_STUB_LOG + "\\"",
      "exec \\"" + process.execPath + "\\" \\"" + join(pkg, "dist", "cli.js") + "\\" \\"$@\\"",
      "",
    ].join("\\n"), { mode: 0o755 });
  }
  process.exit(0);
}
process.exit(1);
`;

const npxStub = `
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
appendFileSync(process.env.RUNNEL_STUB_LOG, "npx " + JSON.stringify(args) + "\\n");
if (process.env.FAKE_NPX_EXIT) process.exit(Number(process.env.FAKE_NPX_EXIT));
const home = process.env.HOME || process.env.USERPROFILE;
const target = join(home, ".agents", "skills", "runnel");
if (args.includes("add")) {
  const source = args[args.indexOf("add") + 1];
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  const lockDir = process.env.XDG_STATE_HOME ? join(process.env.XDG_STATE_HOME, "skills") : join(home, ".agents");
  mkdirSync(lockDir, { recursive: true });
  const mode = process.env.FAKE_LOCK_MODE || "landed";
  const lockPath = join(lockDir, ".skill-lock.json");
  if (mode === "resort") {
    // Re-sort lock keys exactly like skills >=1.10 on picker submit; values unchanged.
    let lock = {};
    try { lock = JSON.parse(readFileSync(lockPath, "utf8")); } catch {}
    const sorted = (v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, val]) => [k, sorted(val)])) : Array.isArray(v) ? v.map(sorted) : v;
    writeFileSync(lockPath, JSON.stringify(sorted(lock)) + "\\n");
  } else if (mode !== "cancel") {
    let lock = {};
    try { lock = JSON.parse(readFileSync(lockPath, "utf8")); } catch {}
    lock.skills = { ...(lock.skills || {}), runnel: { installedAt: "2026-01-01T00:00:00.000Z", updatedAt: new Date().toISOString(), source } };
    if (mode === "landed") lock.lastSelectedAgents = process.env.FAKE_LOCK_AGENTS ? JSON.parse(process.env.FAKE_LOCK_AGENTS) : ["codex"];
    writeFileSync(lockPath, JSON.stringify(lock));
  }
  process.exit(0);
}
if (args.includes("remove")) {
  rmSync(target, { recursive: true, force: true });
  process.exit(0);
}
process.exit(1);
`;

interface StubEnvironment {
  parent: string;
  bin: string;
  globalRoot: string;
  configHome: string;
  fakeHome: string;
  log: string;
  env: (extra?: Record<string, string | undefined>) => NodeJS.ProcessEnv;
  readLog: () => string;
}

function stubEnvironment(t: TestContext): StubEnvironment {
  const parent = mkdtempSync(join(tmpdir(), "runnel-skill-update-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const bin = join(parent, "bin");
  const globalRoot = join(parent, "global");
  const configHome = join(parent, "config");
  const fakeHome = join(parent, "home");
  const log = join(parent, "stub-log.txt");
  mkdirSync(bin, { recursive: true });
  mkdirSync(globalRoot, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  writeFileSync(log, "");
  const npmStubPath = join(parent, "npm-stub.mjs");
  const npxStubPath = join(parent, "npx-stub.mjs");
  writeFileSync(npmStubPath, npmStub);
  writeFileSync(npxStubPath, npxStub);
  const node = process.execPath;
  if (process.platform === "win32") {
    writeFileSync(join(bin, "npm.cmd"), `@echo off\r\n"${node}" "${npmStubPath}" %*\r\n`);
    writeFileSync(join(bin, "npx.cmd"), `@echo off\r\n"${node}" "${npxStubPath}" %*\r\n`);
  } else {
    writeFileSync(join(bin, "npm"), `#!/bin/sh\nexec "${node}" "${npmStubPath}" "$@"\n`, {
      mode: 0o755,
    });
    writeFileSync(join(bin, "npx"), `#!/bin/sh\nexec "${node}" "${npxStubPath}" "$@"\n`, {
      mode: 0o755,
    });
  }
  const env = (extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => {
    const merged: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(merged)) {
      const upper = key.toUpperCase();
      if (
        upper === "PATH" ||
        [
          "AI_AGENT",
          "CLAUDECODE",
          "CURSOR_AGENT",
          "CURSOR_EXTENSION_HOST_ROLE",
          "CURSOR_TRACE_ID",
          "GEMINI_CLI",
          "ANTIGRAVITY_AGENT",
          "AUGMENT_AGENT",
          "REPL_ID",
          "COPILOT_MODEL",
          "COPILOT_ALLOW_ALL",
          "COPILOT_GITHUB_TOKEN",
        ].includes(upper) ||
        upper.startsWith("CLAUDE_CODE") ||
        upper.startsWith("CODEX_") ||
        upper.startsWith("OPENCODE") ||
        upper.startsWith("COPILOT_") ||
        upper.startsWith("AIDER_")
      )
        delete merged[key];
    }
    delete merged["CI"];
    delete merged["RUNNEL_NO_SKILL_PROMPT"];
    delete merged["XDG_STATE_HOME"];
    const pathValue = [bin, process.env["PATH"] ?? ""].join(delimiter);
    merged["PATH"] = pathValue;
    merged["Path"] = pathValue;
    merged["HOME"] = fakeHome;
    merged["USERPROFILE"] = fakeHome;
    merged["RUNNEL_HOME"] = configHome;
    merged["FAKE_GLOBAL_ROOT"] = globalRoot;
    merged["RUNNEL_STUB_LOG"] = log;
    merged["FAKE_LATEST_VERSION"] = "1.2.3";
    merged["FAKE_DEV_VERSION"] = "1.3.0-dev.20261215.1";
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    return merged;
  };
  return {
    parent,
    bin,
    globalRoot,
    configHome,
    fakeHome,
    log,
    env,
    readLog: () => readFileSync(log, "utf8"),
  };
}

const cli = (environment: StubEnvironment, args: string[], extra?: Record<string, string>) =>
  spawnSync(process.execPath, [executable, ...args], {
    env: environment.env(extra),
    encoding: "utf8",
    timeout: 20000,
  });

test("prompt gating covers TTY, CI, --json, help, version, env var, stored preference and exclusions", () => {
  const base = {
    args: ["ls"],
    env: {} as NodeJS.ProcessEnv,
    stdinIsTTY: true,
    stdoutIsTTY: true,
    hasStoredPreference: false,
  };
  assert.equal(shouldPromptForSkillInstall(base), true);
  assert.equal(shouldPromptForSkillInstall({ ...base, hasStoredPreference: true }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, stdinIsTTY: false }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, stdoutIsTTY: false }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, env: { CI: "true" } }), false);
  assert.equal(
    shouldPromptForSkillInstall({ ...base, env: { RUNNEL_NO_SKILL_PROMPT: "1" } }),
    false
  );
  for (const value of ["true", "yes", " TRUE "])
    assert.equal(
      shouldPromptForSkillInstall({ ...base, env: { RUNNEL_NO_SKILL_PROMPT: value } }),
      false,
      value
    );
  for (const env of [
    { CLAUDECODE: "1" },
    { CLAUDE_CODE: "1" },
    { CLAUDE_CODE_ENTRYPOINT: "cli" },
    { AI_AGENT: "opencode" },
    { COPILOT_MODEL: "gpt" },
    { COPILOT_ALLOW_ALL: "1" },
    { COPILOT_GITHUB_TOKEN: "x" },
    { CURSOR_TRACE_ID: "x" },
    { ANTIGRAVITY_AGENT: "1" },
    { AUGMENT_AGENT: "1" },
    { REPL_ID: "x" },
    { CODEX_HOME: "/x" },
    { CODEX_SANDBOX: "1" },
    { OPENCODE: "1" },
    { OPENCODE_API_KEY: "x" },
    { GEMINI_CLI: "1" },
    { CURSOR_AGENT: "1" },
    { AIDER_MODEL: "gpt" },
  ])
    assert.equal(shouldPromptForSkillInstall({ ...base, env }), false, JSON.stringify(env));
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["server", "stop"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["server", "status"] }), true);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["ls", "--json"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["ls", "--help"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["--help"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["--version"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["-v"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["skill", "status"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["update"] }), false);
  assert.equal(shouldPromptForSkillInstall({ ...base, args: ["help", "ls"] }), false);
  assert.equal(
    shouldPromptForSkillInstall({ ...base, args: ["--runnel-server-instance=abc"] }),
    false
  );
  assert.equal(shouldPromptForSkillInstall({ ...base, args: [] }), false);
});

test("channel inference, dist tags and version ordering", () => {
  assert.equal(inferUpdateChannel("1.2.3"), "stable");
  assert.equal(inferUpdateChannel("1.3.0-dev.20261215.1"), "dev");
  assert.equal(inferUpdateChannel("0.0.0-dev.0"), "dev");
  assert.equal(channelDistTag("stable"), "latest");
  assert.equal(channelDistTag("dev"), "dev");
  assert.equal(compareVersions("1.0.0-dev.2", "1.0.0-dev.10"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0-dev.1"), 1);
  assert.equal(compareVersions("2.0.0", "10.0.0"), -1);
  assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
});

test("placeholder and downgrade refusal, with explicit-channel escape", () => {
  assert.equal(isPlaceholderVersion("0.0.0"), true);
  assert.equal(isPlaceholderVersion("0.0.0-dev.1"), true);
  assert.equal(isPlaceholderVersion("0.0.1"), false);
  assert.equal(isPlaceholderVersion("1.0.0-0"), false);
  assert.deepEqual(
    assessUpdateTarget({
      installedVersion: "1.0.0",
      targetVersion: "0.0.0-dev.1",
      explicitChannel: true,
    }),
    {
      kind: "refuse",
      code: "no-stable-release",
      message: "Refusing to update: 0.0.0-dev.1 is a placeholder build, not a release.",
    }
  );
  const downgrade = assessUpdateTarget({
    installedVersion: "2.0.0",
    targetVersion: "1.0.0",
    explicitChannel: false,
  });
  assert.equal(downgrade.kind, "refuse");
  if (downgrade.kind === "refuse") assert.equal(downgrade.code, "downgrade");
  assert.deepEqual(
    assessUpdateTarget({
      installedVersion: "2.0.0",
      targetVersion: "1.0.0",
      explicitChannel: true,
    }),
    { kind: "update" }
  );
  assert.deepEqual(
    assessUpdateTarget({
      installedVersion: "1.0.0",
      targetVersion: "1.0.0",
      explicitChannel: false,
    }),
    { kind: "up-to-date" }
  );
});

test("install-method detection and Windows npm invocation", () => {
  const root = join(tmpdir(), "global-root");
  assert.equal(isGlobalNpmInstall(join(root, "@abijith-suresh", "runnel"), root), true);
  assert.equal(isGlobalNpmInstall(join(tmpdir(), "checkout", "apps", "cli"), root), false);
  assert.equal(isGlobalNpmInstall(join(root, "runnel-cache"), root), false);
  // Windows fallback: no shim/script anywhere -> npm.cmd with a shell.
  assert.deepEqual(
    executableInvocation("npm", ["install", "-g", "x@1.0.0"], "win32", {
      env: { PATH: "" },
      execPath: join(tmpdir(), "runnel-no-node", "node.exe"),
    }),
    { command: "npm.cmd", args: ["install", "-g", "x@1.0.0"], shell: true }
  );
  // Windows preferred: node's own npm/npx entry script next to the shim, even
  // when the path contains spaces (no shell involved).
  const spacedParent = mkdtempSync(join(tmpdir(), "runnel-spaced-"));
  try {
    const spaced = join(spacedParent, "John Doe");
    const script = join(spaced, "node_modules", "npm", "bin", "npx-cli.js");
    mkdirSync(join(spaced, "node_modules", "npm", "bin"), { recursive: true });
    writeFileSync(join(spaced, "npx.cmd"), "@echo off\r\n");
    writeFileSync(script, "");
    assert.equal(windowsNpmScriptPath("npx", [spaced], join(spaced, "node.exe")), script);
    assert.deepEqual(
      executableInvocation("npx", ["--yes", "skills@1"], "win32", {
        env: { PATH: spaced },
        execPath: join(spaced, "node.exe"),
      }),
      { command: join(spaced, "node.exe"), args: [script, "--yes", "skills@1"], shell: false }
    );
  } finally {
    rmSync(spacedParent, { recursive: true, force: true });
  }
  assert.deepEqual(executableInvocation("npm", ["root", "-g"], "linux"), {
    command: "npm",
    args: ["root", "-g"],
    shell: false,
  });
  const base = [
    "--yes",
    `skills@${SKILLS_CLI_VERSION}`,
    "add",
    "/abs/skills/runnel",
    "-g",
    "--skill",
    "*",
    "--copy",
    "--no-telemetry",
  ];
  assert.deepEqual(skillInstallArgs("/abs/skills/runnel", { interactive: true }), base);
  // Clean HOME, no stored agents: bounded fallback, never bare `-y`, never `'*'`.
  const cleanArgs = skillInstallArgs("/abs/skills/runnel", { env: {} });
  assert.deepEqual(cleanArgs, [...base, "--agent", "universal", "-y"]);
  assert.equal(
    cleanArgs.includes("*") && cleanArgs[cleanArgs.indexOf("--agent") + 1] === "*",
    false
  );
  assert.deepEqual(skillInstallArgs("/abs/skills/runnel", { env: { OPENCODE: "1" } }), [
    ...base,
    "--agent",
    "universal",
    "opencode",
    "-y",
  ]);
  assert.deepEqual(
    skillInstallArgs("/abs/skills/runnel", { agents: ["codex", "claude-code"], env: {} }),
    [...base, "--agent", "codex", "claude-code", "universal", "-y"]
  );
  assert.deepEqual(skillRemoveArgs(), [
    "--yes",
    `skills@${SKILLS_CLI_VERSION}`,
    "remove",
    "runnel",
    "-g",
    "-y",
    "--no-telemetry",
  ]);
  assert.equal(NPM_VIEW_TIMEOUT_MS, 120_000);
  assert.equal(NPM_INSTALL_TIMEOUT_MS, 600_000);
  assert.equal(VERIFY_TIMEOUT_MS, 60_000);
  assert.equal(SKILLS_CLI_TIMEOUT_MS, 300_000);
});

test("subprocess timeout terminates a hung child", async () => {
  const started = Date.now();
  const result = await runInvocationCapture(
    {
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      shell: false,
    },
    { timeoutMs: 150, killGraceMs: 200 }
  );
  assert.equal(result.code, 124);
  assert.ok(Date.now() - started < 10000, "hung child was not terminated promptly");
});

test("skill lock path follows skills@1.11.0 and lastSelectedAgents round-trips", async (t) => {
  const environment = stubEnvironment(t);
  const xdgState = join(environment.parent, "state");
  assert.equal(
    skillLockPath({ XDG_STATE_HOME: xdgState, HOME: environment.fakeHome }),
    join(xdgState, "skills", ".skill-lock.json")
  );
  assert.equal(
    skillLockPath({ HOME: environment.fakeHome }),
    join(environment.fakeHome, ".agents", ".skill-lock.json")
  );
  mkdirSync(join(xdgState, "skills"), { recursive: true });
  writeFileSync(
    join(xdgState, "skills", ".skill-lock.json"),
    JSON.stringify({ version: 3, skills: {}, lastSelectedAgents: ["codex", "claude-code"] })
  );
  assert.deepEqual(await readLastSelectedAgents({ XDG_STATE_HOME: xdgState }), [
    "codex",
    "claude-code",
  ]);
  assert.equal(await readLastSelectedAgents({ HOME: environment.fakeHome }), null);
});

test("status reflects files on disk: byte-compare against the bundled copy", async (t) => {
  const environment = stubEnvironment(t);
  await writeSkillPreference(environment.configHome, "installed", manifestVersion, new Date(), [
    "codex",
  ]);
  const stale = await getSkillStatus(environment.configHome, environment.fakeHome);
  assert.equal(stale.installed, false, "preference alone must not claim installed");
  assert.equal(stale.matchesBundled, false);
  assert.deepEqual(stale.agents, ["codex"]);

  const { cpSync } = await import("node:fs");
  const { bundledSkillDirectory } = await import("../dist/skill.js");
  cpSync(bundledSkillDirectory(), join(environment.fakeHome, ".agents", "skills", "runnel"), {
    recursive: true,
  });
  const fresh = await getSkillStatus(environment.configHome, environment.fakeHome);
  assert.equal(fresh.installed, true);
  assert.equal(fresh.matchesBundled, true);
  assert.equal(await skillCopyMatchesBundled(environment.fakeHome), true);

  writeFileSync(
    join(environment.fakeHome, ".agents", "skills", "runnel", "SKILL.md"),
    "tampered\n"
  );
  const tampered = await getSkillStatus(environment.configHome, environment.fakeHome);
  assert.equal(tampered.installed, true);
  assert.equal(tampered.matchesBundled, false);
});

test("interactive picker cancel (exit 0, lock unchanged) installs and stores nothing", async (t) => {
  const environment = stubEnvironment(t);
  const lockDir = join(environment.fakeHome, ".agents");
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, ".skill-lock.json"),
    JSON.stringify({
      version: 3,
      skills: { runnel: { updatedAt: "2026-01-01T00:00:00.000Z" } },
      lastSelectedAgents: ["opencode"],
    })
  );
  const cancelled = await installSkill({
    directory: environment.configHome,
    env: environment.env({ FAKE_LOCK_MODE: "cancel" }),
    interactive: true,
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.installed, false);
  assert.deepEqual(cancelled.agents, []);
  assert.equal(await readSkillPreference(environment.configHome), null);
  assert.equal(existsSync(join(environment.configHome, "preferences.json")), false);

  // Landed entry but unchanged lastSelectedAgents: store agents: [] (not the stale field).
  const unchanged = await installSkill({
    directory: environment.configHome,
    env: environment.env({ FAKE_LOCK_MODE: "unchanged" }),
    interactive: true,
  });
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.installed, true);
  assert.deepEqual(unchanged.agents, []);
  assert.deepEqual((await readSkillPreference(environment.configHome))?.agents, []);
});

test("re-sorted lock entry on confirm-cancel is not landed; a real change is", async (t) => {
  const environment = stubEnvironment(t);
  const lockDir = join(environment.fakeHome, ".agents");
  mkdirSync(lockDir, { recursive: true });
  // Pre-existing entry with reversed (unsorted) keys, as written by skills <=1.9.
  writeFileSync(
    join(lockDir, ".skill-lock.json"),
    '{"version":3,"skills":{"runnel":{"updatedAt":"2026-01-01T00:00:00.000Z","sourceUrl":"/old","source":"/old","skillFolderHash":"abc","installedAt":"2026-01-01T00:00:00.000Z"}},"lastSelectedAgents":["opencode"]}\n'
  );
  const cancelled = await installSkill({
    directory: environment.configHome,
    env: environment.env({ FAKE_LOCK_MODE: "resort" }),
    interactive: true,
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.installed, false);
  assert.deepEqual(cancelled.agents, []);
  assert.equal(await readSkillPreference(environment.configHome), null);

  const landed = await installSkill({
    directory: environment.configHome,
    env: environment.env({ FAKE_LOCK_MODE: "landed" }),
    interactive: true,
  });
  assert.equal(landed.ok, true);
  assert.equal(landed.installed, true);
  assert.deepEqual(landed.agents, ["codex"]);
  assert.equal((await readSkillPreference(environment.configHome))?.choice, "installed");
});

test("Windows .cmd fallback rejects whitespace args with a clear error; spawn throws resolve", async () => {
  const rejected = await runInvocationCapture(
    executableInvocation("npm", ["install", "-g", "bad arg"], "win32", {
      env: { PATH: "" },
      execPath: join(tmpdir(), "runnel-no-node", "node.exe"),
    })
  );
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /Refusing to run through a shell/);
  const spawned = await runInvocationCapture({ command: "", args: [], shell: false });
  assert.equal(spawned.code, 1);
});

test("skill installs, reports status, removes, and stores preference in the config dir", async (t) => {
  const environment = stubEnvironment(t);
  const before = cli(environment, ["skill", "status", "--json"]);
  assert.equal(before.status, 0, before.stderr);
  assert.deepEqual(JSON.parse(before.stdout), {
    ok: true,
    installed: false,
    skillVersion: null,
    cliVersion: manifestVersion,
    upToDate: null,
    preference: null,
    agents: [],
    matchesBundled: false,
    path: join(environment.fakeHome, ".agents", "skills", "runnel"),
  });

  const installed = cli(environment, ["skill", "install"]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, /Installed the runnel agent skill/);
  const logAfterInstall = environment.readLog();
  assert.match(
    logAfterInstall,
    new RegExp(
      `npx \\["--yes","skills@${SKILLS_CLI_VERSION.replace(".", "\\.")}","add","[^"]*skills[/\\\\]+runnel","-g","--skill","\\*","--copy","--no-telemetry","--agent","universal","-y"\\]`
    )
  );
  const preference = await readSkillPreference(environment.configHome);
  assert.equal(preference?.choice, "installed");
  assert.equal(preference?.version, manifestVersion);
  assert.equal(new Date(preference?.at ?? "").toISOString(), preference?.at);
  const stored = JSON.parse(readFileSync(join(environment.configHome, "preferences.json"), "utf8"));
  assert.deepEqual(Object.keys(stored), ["skill"]);
  assert.deepEqual(Object.keys(stored.skill).sort(), ["agents", "at", "choice", "version"]);
  assert.deepEqual(stored.skill.agents, ["codex"]);

  const status = await getSkillStatus(environment.configHome, environment.fakeHome);
  assert.equal(status.installed, true);
  assert.equal(status.skillVersion, manifestVersion);
  assert.equal(status.upToDate, true);
  assert.deepEqual(status.agents, ["codex"]);
  assert.equal(status.matchesBundled, true);

  const removed = cli(environment, ["skill", "remove"]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(environment.readLog(), /"remove","runnel","-g","-y","--no-telemetry"/);
  const declined = await readSkillPreference(environment.configHome);
  assert.equal(declined?.choice, "declined");
  assert.equal(declined?.agents, undefined);
  const afterRemove = await getSkillStatus(environment.configHome, environment.fakeHome);
  assert.equal(afterRemove.installed, false);
  assert.deepEqual(afterRemove.agents, []);
});

test("skill install --json prints one machine-readable result", (t) => {
  const environment = stubEnvironment(t);
  const installed = cli(environment, ["skill", "install", "--json"]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(JSON.parse(installed.stdout), {
    ok: true,
    installed: true,
    version: manifestVersion,
    agents: ["codex"],
  });
});

test("skill lock read refuses a FIFO instead of hanging", async (t) => {
  if (process.platform === "win32") return;
  const environment = stubEnvironment(t);
  const stateDir = join(environment.parent, "fifo-state", "skills");
  mkdirSync(stateDir, { recursive: true });
  const fifo = spawnSync("mkfifo", [join(stateDir, ".skill-lock.json")], { encoding: "utf8" });
  assert.equal(fifo.status, 0, fifo.stderr);
  const { readSkillLockSnapshot } = await import("../dist/skill.js");
  const snapshot = await readSkillLockSnapshot({
    XDG_STATE_HOME: join(environment.parent, "fifo-state"),
  });
  assert.deepEqual(snapshot, { agents: null, entry: null });
});

test("failed skill install stores nothing and exits 1", (t) => {
  const environment = stubEnvironment(t);
  const failed = cli(environment, ["skill", "install"], { FAKE_NPX_EXIT: "1" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Cannot install the runnel agent skill/);
  assert.equal(existsSync(join(environment.configHome, "preferences.json")), false);
});

test("skill path and print keep working offline", () => {
  const path = spawnSync(process.execPath, [executable, "skill", "path"], {
    env: { ...process.env, RUNNEL_HOME: "invalid-relative-catalog" },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(path.status, 0, path.stderr);
  assert.match(path.stdout, /skills[/\\]runnel[/\\]SKILL\.md\r?\n$/);
  const printed = spawnSync(process.execPath, [executable, "skill", "print"], {
    env: { ...process.env, RUNNEL_HOME: "invalid-relative-catalog" },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, /^---\r?\nname: runnel\r?\n/);
});

test("update --check reports installed, target and channel without installing", (t) => {
  const environment = stubEnvironment(t);
  // Explicit channel: the manifest version is stamped (`1.0.0-dev.*`) by the
  // Publish workflow, so never depend on channel inference from it here.
  const text = cli(environment, ["update", "--check", "--channel", "stable"]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, new RegExp(`Installed: ${manifestVersion.replaceAll(".", "\\.")}`));
  assert.match(text.stdout, /Available: 1\.2\.3 \(stable channel\)/);
  assert.match(text.stdout, /Update available/);
  assert.match(text.stdout, /Install method: unsupported/);
  assert.doesNotMatch(environment.readLog(), /"install"/);

  const json = cli(environment, ["update", "--check", "--channel", "stable", "--json"]);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(parsed).sort(), [
    "channel",
    "from",
    "installMethod",
    "note",
    "ok",
    "skillRefreshed",
    "to",
    "updateAvailable",
    "updated",
  ]);
  assert.deepEqual(parsed, {
    ok: true,
    channel: "stable",
    from: manifestVersion,
    to: "1.2.3",
    updated: false,
    skillRefreshed: false,
    updateAvailable: true,
    installMethod: "unsupported",
    note: "An update would be refused: runnel update only works for a global npm install. Run: npm install -g @abijith-suresh/runnel@latest",
  });

  const dev = cli(environment, ["update", "--check", "--channel", "dev", "--json"]);
  assert.equal(dev.status, 0, dev.stderr);
  assert.equal(JSON.parse(dev.stdout).channel, "dev");
  assert.equal(JSON.parse(dev.stdout).to, "1.3.0-dev.20261215.1");
  assert.match(environment.readLog(), /"view","@abijith-suresh\/runnel@dev","version"/);
});

test("update refuses placeholders and unsupported installs in JSON mode", (t) => {
  const environment = stubEnvironment(t);
  const placeholder = cli(environment, ["update", "--check", "--channel", "stable", "--json"], {
    FAKE_LATEST_VERSION: "0.0.0-dev.1",
  });
  // --check is read-only for any install method: exit 0, with a refusal note.
  assert.equal(placeholder.status, 0, placeholder.stderr);
  assert.deepEqual(JSON.parse(placeholder.stdout), {
    ok: true,
    channel: "stable",
    from: manifestVersion,
    to: "0.0.0-dev.1",
    updated: false,
    skillRefreshed: false,
    updateAvailable: false,
    installMethod: "unsupported",
    note: "Refusing to update: 0.0.0-dev.1 is a placeholder build, not a release.",
  });

  const lookupFailed = cli(environment, ["update", "--check", "--channel", "stable", "--json"], {
    FAKE_NPM_VIEW_FAIL: "1",
  });
  assert.equal(lookupFailed.status, 1);
  assert.equal(JSON.parse(lookupFailed.stdout).code, "update-check-failed");

  const unsupported = cli(environment, ["update", "--channel", "stable", "--json"]);
  assert.equal(unsupported.status, 1);
  assert.equal(JSON.parse(unsupported.stdout).code, "unsupported-install");
  assert.equal(JSON.parse(unsupported.stdout).to, null);
  assert.match(unsupported.stderr, /npm install -g @abijith-suresh\/runnel@latest/);
});

function fakePackage(environment: StubEnvironment): string {
  const pkg = join(environment.globalRoot, "@abijith-suresh", "runnel");
  mkdirSync(join(pkg, "dist"), { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@abijith-suresh/runnel",
      version: "2.0.0",
      bin: { runnel: "dist/cli.js" },
    })
  );
  writeFileSync(
    join(pkg, "dist", "cli.js"),
    'process.stdout.write((process.env.FAKE_INSTALLED_VERSION || "2.0.0") + "\\n");\n'
  );
  return pkg;
}

function capture() {
  let text = "";
  return {
    stream: {
      write: (chunk: string) => {
        text += chunk;
        return true;
      },
    },
    text: () => text,
  };
}

test("update entry invocation: win32 always uses the JS entry under node, never a shell", () => {
  const jsBinary = join(tmpdir(), "pkg", "dist", "cli.js");
  assert.deepEqual(
    updateEntryInvocation(["--version"], {
      platform: "win32",
      shimPath: join(tmpdir(), "runnel.cmd"),
      useShim: true,
      jsBinary,
    }),
    { command: process.execPath, args: [jsBinary, "--version"], shell: false }
  );
  assert.deepEqual(
    updateEntryInvocation(["--version"], {
      platform: "linux",
      shimPath: "/usr/local/bin/runnel",
      useShim: true,
      jsBinary,
    }),
    { command: "/usr/local/bin/runnel", args: ["--version"], shell: false }
  );
  assert.deepEqual(
    updateEntryInvocation(["--version"], {
      platform: "linux",
      shimPath: "/usr/local/bin/runnel",
      useShim: false,
      jsBinary,
    }),
    { command: process.execPath, args: [jsBinary, "--version"], shell: false }
  );
});

test("update stops the server, installs the exact target, verifies and refreshes the skill", async (t) => {
  const environment = stubEnvironment(t);
  const pkg = fakePackage(environment);
  await writeSkillPreference(environment.configHome, "installed", "1.0.0");
  const events: string[] = [];
  const stdout = capture();
  const stderr = capture();
  const outcome = await runUpdate({
    directory: environment.configHome,
    installedVersion: "1.0.0",
    env: environment.env(),
    packageRoot: pkg,
    globalRoot: environment.globalRoot,
    stopServer: async () => {
      events.push("stop");
      return true;
    },
    json: true,
    stdout: stdout.stream as never,
    stderr: stderr.stream as never,
  });
  assert.equal(outcome.exitCode, 0, stderr.text());
  assert.deepEqual(events, ["stop"]);
  assert.deepEqual(outcome.result, {
    ok: true,
    channel: "stable",
    from: "1.0.0",
    to: "1.2.3",
    updated: true,
    skillRefreshed: true,
  });
  const log = environment.readLog();
  assert.match(log, /"install","-g","@abijith-suresh\/runnel@1\.2\.3"/);
  assert.match(log, /binary \["skill","install"\]/);
  if (process.platform !== "win32") assert.match(log, /shim --version/);
  assert.match(stderr.text(), /1\.0\.0 → 1\.2\.3/);
});

test("failed skill refresh after a successful update exits 0 with skillRefreshed false", async (t) => {
  const environment = stubEnvironment(t);
  const pkg = fakePackage(environment);
  await writeSkillPreference(environment.configHome, "installed", "1.0.0");
  const stderr = capture();
  const outcome = await runUpdate({
    directory: environment.configHome,
    installedVersion: "1.0.0",
    env: environment.env({ FAKE_BINARY_SKILL_EXIT: "3" }),
    packageRoot: pkg,
    globalRoot: environment.globalRoot,
    stopServer: async () => false,
    stdout: capture().stream as never,
    stderr: stderr.stream as never,
  });
  assert.equal(outcome.exitCode, 0, stderr.text());
  assert.deepEqual(outcome.result, {
    ok: true,
    channel: "stable",
    from: "1.0.0",
    to: "1.2.3",
    updated: true,
    skillRefreshed: false,
  });
  assert.match(stderr.text(), /Warning: the agent skill could not be refreshed/);
  assert.match(environment.readLog(), /binary \["skill","install"\]/);
});

test("update failures: downgrade refusal, install failure and verification failure", async (t) => {
  const environment = stubEnvironment(t);
  const pkg = fakePackage(environment);
  const stopped: string[] = [];
  const refused = await runUpdate({
    directory: environment.configHome,
    installedVersion: "2.0.0",
    env: environment.env({ FAKE_LATEST_VERSION: "1.0.0" }),
    packageRoot: pkg,
    globalRoot: environment.globalRoot,
    stopServer: async () => {
      stopped.push("stop");
      return false;
    },
    stdout: capture().stream as never,
    stderr: capture().stream as never,
  });
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.result.code, "downgrade");
  assert.deepEqual(stopped, []);

  // A server we cannot stop (e.g. a foreground instance) refuses the update
  // before any files are replaced.
  fakePackage(environment);
  const logBeforeStop = environment.readLog().length;
  const stopStderr = capture();
  const stopFailed = await runUpdate({
    directory: environment.configHome,
    installedVersion: "1.0.0",
    env: environment.env(),
    packageRoot: pkg,
    globalRoot: environment.globalRoot,
    stopServer: async () => {
      throw new Error("busy");
    },
    stdout: capture().stream as never,
    stderr: stopStderr.stream as never,
  });
  assert.equal(stopFailed.exitCode, 1);
  assert.equal(stopFailed.result.code, "stop-failed");
  assert.match(stopStderr.text(), /Stop it with Ctrl\+C there, then run update again/);
  assert.doesNotMatch(environment.readLog().slice(logBeforeStop), /"install"/);

  // Install failure: the old binary still answers, so the stopped server relaunches.
  fakePackage(environment);
  const relaunched: string[] = [];
  const installStderr = capture();
  const installFailed = await runUpdate({
    directory: environment.configHome,
    installedVersion: "1.0.0",
    env: environment.env({ FAKE_NPM_INSTALL_FAIL: "1" }),
    packageRoot: pkg,
    globalRoot: environment.globalRoot,
    stopServer: async () => true,
    relaunchServer: async (directory) => {
      relaunched.push(directory);
      return true;
    },
    stdout: capture().stream as never,
    stderr: installStderr.stream as never,
  });
  assert.equal(installFailed.exitCode, 1);
  assert.equal(installFailed.result.code, "install-failed");
  assert.equal(installFailed.result.updated, false);
  assert.deepEqual(relaunched, [environment.configHome]);
  assert.match(installStderr.text(), /background server was restarted/);
  assert.match(installStderr.text(), /run `runnel update` again/);

  fakePackage(environment);
  const verifyRelaunched: string[] = [];
  const verifyStderr = capture();
  const verifyFailed = await runUpdate({
    directory: environment.configHome,
    installedVersion: "1.0.0",
    env: environment.env({ FAKE_INSTALLED_VERSION: "9.9.9" }),
    packageRoot: pkg,
    globalRoot: environment.globalRoot,
    stopServer: async () => true,
    relaunchServer: async (directory) => {
      verifyRelaunched.push(directory);
      return true;
    },
    stdout: capture().stream as never,
    stderr: verifyStderr.stream as never,
  });
  assert.equal(verifyFailed.exitCode, 1);
  assert.equal(verifyFailed.result.code, "verify-failed");
  assert.deepEqual(verifyRelaunched, [environment.configHome]);
  assert.match(
    verifyStderr.text(),
    /Recovery: the installed files may already be the new version\. To roll back, run `npm install -g @abijith-suresh\/runnel@1\.0\.0`/
  );
  assert.match(verifyStderr.text(), /background server was restarted/);
});

test("update --json keeps npm install noise off stdout", async (t) => {
  const environment = stubEnvironment(t);
  const pkg = fakePackage(environment);
  const runner = join(environment.parent, "runner.mjs");
  writeFileSync(
    runner,
    `import { runUpdate } from ${JSON.stringify(new URL("../dist/update.js", import.meta.url).href)};\n` +
      `const outcome = await runUpdate({ directory: process.env.RUNNEL_HOME, installedVersion: "1.0.0", packageRoot: ${JSON.stringify(pkg)}, globalRoot: process.env.FAKE_GLOBAL_ROOT, stopServer: async () => false, json: true });\n` +
      `process.stdout.write("RESULT:" + JSON.stringify(outcome.result) + "\\n");\n`
  );
  const ran = spawnSync(process.execPath, [runner], {
    env: environment.env(),
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /RESULT:.*\"ok\":true/);
  assert.doesNotMatch(ran.stdout, /npm-install-noise/);
});

async function promptRun(
  t: TestContext,
  answer: string,
  extra: Record<string, string> = {},
  seedPreference: boolean = false,
  promptTimeoutMs?: number
) {
  const environment = stubEnvironment(t);
  if (seedPreference) await writeSkillPreference(environment.configHome, "declined", "0.0.1");
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = "";
  let err = "";
  stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  stderr.setEncoding("utf8").on("data", (chunk: string) => (err += chunk));
  stdin.end(answer);
  const prompted = await maybePromptForSkillInstall(environment.configHome, {
    args: ["ls"],
    env: environment.env(extra),
    stdin,
    stdout,
    stderr,
    stdinIsTTY: true,
    stdoutIsTTY: true,
    ...(promptTimeoutMs === undefined ? {} : { promptTimeoutMs }),
  });
  return { environment, prompted, out: () => out, err: () => err };
}

test("first-run prompt: yes installs, no declines, failures store nothing", async (t) => {
  const yes = await promptRun(t, "y\n");
  assert.equal(yes.prompted, true);
  assert.match(
    yes.out(),
    /^Install the runnel agent skill so your coding agents know how to use runnel\? You'll choose which agents next\. \[Y\/n\] /
  );
  const yesPreference = await readSkillPreference(yes.environment.configHome);
  assert.equal(yesPreference?.choice, "installed");
  assert.deepEqual(yesPreference?.agents, ["codex"]);
  // Interactive installs delegate agent choice to the Skills CLI picker:
  // no `--agent` and no `-y` in the invocation.
  const yesLog = yes.environment.readLog();
  assert.doesNotMatch(yesLog, /"--agent"/);
  assert.doesNotMatch(yesLog, /"-y"/);

  const enter = await promptRun(t, "\n");
  assert.equal((await readSkillPreference(enter.environment.configHome))?.choice, "installed");

  const no = await promptRun(t, "n\n");
  assert.equal(no.prompted, true);
  assert.equal((await readSkillPreference(no.environment.configHome))?.choice, "declined");
  assert.doesNotMatch(no.environment.readLog(), /"add"/);

  const failed = await promptRun(t, "yes\n", { FAKE_NPX_EXIT: "1" });
  assert.equal(failed.prompted, true);
  assert.match(failed.err(), /Tip: run `runnel skill install` later/);
  assert.equal(await readSkillPreference(failed.environment.configHome), null);

  const stored = await promptRun(t, "y\n", {}, true);
  assert.equal(stored.prompted, false);
  assert.equal(stored.out(), "");

  // EOF/Ctrl-D is no answer: store nothing, install nothing.
  const eof = await promptRun(t, "");
  assert.equal(eof.prompted, true);
  assert.equal(await readSkillPreference(eof.environment.configHome), null);
  assert.doesNotMatch(eof.environment.readLog(), /"add"/);

  // Timeout is also no answer: store nothing.
  const timedOutEnvironment = stubEnvironment(t);
  const hangingStdin = new PassThrough();
  const timedOut = await maybePromptForSkillInstall(timedOutEnvironment.configHome, {
    args: ["ls"],
    env: timedOutEnvironment.env(),
    stdin: hangingStdin,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    promptTimeoutMs: 25,
  });
  assert.equal(timedOut, true);
  assert.equal(await readSkillPreference(timedOutEnvironment.configHome), null);
  hangingStdin.destroy();
});
