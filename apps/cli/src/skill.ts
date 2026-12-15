import { type ChildProcess, spawn } from "node:child_process";
import { constants, type Dirent, existsSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { getAgentSkillPath } from "./agent-help.js";
import { retryWindowsFileOperation } from "./files.js";
import { packageVersion } from "./paths.js";

/** Pinned Vercel Skills CLI release used for every skill install/remove. */
export const SKILLS_CLI_VERSION = "1.11.0";
export const SKILL_NAME = "runnel";
export const NO_SKILL_PROMPT_ENV = "RUNNEL_NO_SKILL_PROMPT";
/** Internal: forces the non-interactive skill path (used by `update` refreshes). */
export const SKILL_NONINTERACTIVE_ENV = "RUNNEL_SKILL_INSTALL_NONINTERACTIVE";
/** Per-call budget for the Skills CLI subprocess (SIGTERM, then SIGKILL). */
export const SKILLS_CLI_TIMEOUT_MS = 300_000;
export const SKILL_PROMPT_TIMEOUT_MS = 60000;

export type SkillChoice = "installed" | "declined";
export interface SkillPreference {
  choice: SkillChoice;
  version: string;
  at: string;
  agents?: string[];
}
export interface SkillStatus {
  installed: boolean;
  skillVersion: string | null;
  cliVersion: string;
  upToDate: boolean | null;
  preference: SkillPreference | null;
  agents: string[];
  matchesBundled: boolean;
  path: string;
}
export interface CommandInvocation {
  command: string;
  args: string[];
  shell: boolean;
}

/** Agent ids from the Skills CLI lock (`lastSelectedAgents`) look like `claude-code`. */
export function isValidAgentId(value: string): boolean {
  return value.length > 0 && value.length <= 64 && /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function validAgents(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 128) return null;
  if (!value.every((entry) => typeof entry === "string" && isValidAgentId(entry))) return null;
  return [...new Set(value)];
}

/** Filter/dedupe untrusted agent ids (lock file, stored preference). */
function cleanAgents(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((entry) => typeof entry === "string" && isValidAgentId(entry)))];
}

/** The CLI version from the installed package manifest. */
export function cliVersion(): string {
  try {
    return packageVersion();
  } catch {
    return "unknown";
  }
}

/** Absolute path of the bundled skill directory inside the installed package. */
export function bundledSkillDirectory(): string {
  return dirname(getAgentSkillPath());
}

/** Universal Agent Skills location written by `skills add -g`. */
export function installedSkillDirectory(home: string = homedir()): string {
  return join(home, ".agents", "skills", SKILL_NAME);
}

export function skillPreferencesPath(directory: string): string {
  return join(directory, "preferences.json");
}

function isSkillPreference(value: unknown): value is SkillPreference {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (keys !== "at,choice,version" && keys !== "agents,at,choice,version") return false;
  return (
    (record["choice"] === "installed" || record["choice"] === "declined") &&
    typeof record["version"] === "string" &&
    record["version"].length > 0 &&
    typeof record["at"] === "string" &&
    !Number.isNaN(Date.parse(record["at"])) &&
    (record["agents"] === undefined || validAgents(record["agents"]) !== null)
  );
}

/**
 * Stored skill preference, or null when none/corrupt. The preference lives in its
 * own `preferences.json`, read tolerantly, so older Runnel versions that do not
 * know `agents` simply see no preference instead of failing to decode a config.
 */
export async function readSkillPreference(directory: string): Promise<SkillPreference | null> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(
      skillPreferencesPath(directory),
      process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NONBLOCK
    );
    const info = await file.stat();
    if (!info.isFile() || info.size > 65536) return null;
    const buffer = Buffer.alloc(65537);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > 65536) return null;
    const parsed: unknown = JSON.parse(buffer.toString("utf8", 0, length));
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).join(",") !== "skill") return null;
    return isSkillPreference(record["skill"]) ? record["skill"] : null;
  } catch {
    return null;
  } finally {
    await file?.close().catch(() => undefined);
  }
}

/** Atomically store `{ "skill": { choice, version, at, agents? } }` in the config directory. */
export async function writeSkillPreference(
  directory: string,
  choice: SkillChoice,
  version: string = cliVersion(),
  at: Date = new Date(),
  agents?: string[]
): Promise<SkillPreference> {
  const cleaned = agents === undefined ? undefined : [...new Set(agents.filter(isValidAgentId))];
  const preference: SkillPreference = {
    choice,
    version,
    at: at.toISOString(),
    // Explicit [] is stored (meaning "no agents recorded"); undefined omits the key.
    ...(cleaned === undefined ? {} : { agents: cleaned }),
  };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.preferences-${process.pid}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify({ skill: preference }, null, 2)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await retryWindowsFileOperation(() => rename(temporary, skillPreferencesPath(directory)));
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
  return preference;
}

async function listSkillFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(directory: string, relative: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const childRelative = relative === "" ? entry.name : `${relative}/${entry.name}`;
      const child = join(directory, entry.name);
      let isDirectory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDirectory = (await stat(child)).isDirectory();
        } catch {
          continue;
        }
      }
      if (isDirectory) await walk(child, childRelative);
      else if (entry.isFile() || entry.isSymbolicLink())
        files.push(childRelative.split(sep).join("/"));
    }
  }
  await walk(root, "");
  return files.sort();
}

/** Whether the copy in the canonical dir matches the bundled skill, file by file. */
export async function skillCopyMatchesBundled(
  home: string = homedir(),
  bundledDirectory: string = bundledSkillDirectory()
): Promise<boolean> {
  try {
    const installedDirectory = installedSkillDirectory(home);
    const bundledFiles = await listSkillFiles(bundledDirectory);
    const installedFiles = await listSkillFiles(installedDirectory);
    if (bundledFiles.length === 0 || bundledFiles.join("\n") !== installedFiles.join("\n"))
      return false;
    for (const relative of bundledFiles) {
      const [expected, actual] = await Promise.all([
        readFile(join(bundledDirectory, relative)),
        readFile(join(installedDirectory, relative)),
      ]);
      if (expected.length > 1024 * 1024 || actual.length > 1024 * 1024 || !expected.equals(actual))
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function installedSkillFileExists(home: string): Promise<boolean> {
  try {
    return (await lstat(join(installedSkillDirectory(home), "SKILL.md"))).isFile();
  } catch {
    return false;
  }
}

/** Installed state comes from the universal skill location or a recorded install. */
export async function getSkillStatus(
  directory: string,
  home: string = homedir()
): Promise<SkillStatus> {
  const preference = await readSkillPreference(directory);
  const version = cliVersion();
  const recorded = preference?.choice === "installed" ? preference.version : null;
  const fileInstalled = await installedSkillFileExists(home);
  // Installed means the files are on disk; the preference alone is not proof.
  const installed = fileInstalled;
  return {
    installed,
    skillVersion: recorded,
    cliVersion: version,
    upToDate: recorded === null ? null : recorded === version,
    preference,
    agents: preference?.agents ?? [],
    matchesBundled: fileInstalled ? await skillCopyMatchesBundled(home) : false,
    path: installedSkillDirectory(home),
  };
}

function homeFromEnv(env: NodeJS.ProcessEnv): string {
  return env["HOME"] || env["USERPROFILE"] || homedir();
}

/** Skills CLI global lock path, resolved exactly as `skills@1.11.0` resolves it. */
export function skillLockPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homeFromEnv(env)
): string {
  const xdgStateHome = env["XDG_STATE_HOME"];
  if (xdgStateHome) return join(xdgStateHome, "skills", ".skill-lock.json");
  return join(home, ".agents", ".skill-lock.json");
}

/** Snapshot of the Skills CLI lock fields an install can change. */
export interface SkillLockSnapshot {
  agents: string[] | null;
  entry: unknown;
}

/**
 * Read `lastSelectedAgents` plus this product's lock entry. The snapshot lets
 * install detection tell a landed install (entry new/changed) from a picker
 * cancel the CLI reports as exit 0, and a fresh agent choice from a stale field.
 */
export async function readSkillLockSnapshot(
  env: NodeJS.ProcessEnv = process.env
): Promise<SkillLockSnapshot> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    // Bounded like the preference read: nonblocking open plus a regular-file and
    // size check, so a FIFO or oversized lock can never hang or exhaust memory.
    file = await open(
      skillLockPath(env),
      process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NONBLOCK
    );
    const info = await file.stat();
    if (!info.isFile() || info.size > 1024 * 1024) return { agents: null, entry: null };
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > 1024 * 1024) return { agents: null, entry: null };
    const parsed: unknown = JSON.parse(buffer.toString("utf8", 0, length));
    if (typeof parsed !== "object" || parsed === null) return { agents: null, entry: null };
    const record = parsed as Record<string, unknown>;
    const skills = record["skills"];
    const entry =
      typeof skills === "object" && skills !== null
        ? ((skills as Record<string, unknown>)[SKILL_NAME] ?? null)
        : null;
    return { agents: cleanAgents(record["lastSelectedAgents"]), entry };
  } catch {
    return { agents: null, entry: null };
  } finally {
    await file?.close().catch(() => undefined);
  }
}

/** Agents the user last picked in the Skills CLI picker (`lastSelectedAgents`). */
export async function readLastSelectedAgents(
  env: NodeJS.ProcessEnv = process.env
): Promise<string[] | null> {
  return (await readSkillLockSnapshot(env)).agents;
}

function sameAgentList(a: string[] | null, b: string[] | null): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** Recursive sorted-key stringify, mirroring the Skills CLI's `stringifyLock`. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : entry
  );
}

function lockEntryChanged(before: unknown, after: unknown): boolean {
  return stableStringify(before) !== stableStringify(after);
}

/** The canonical universal agent id in skills@1.11.0 (`AGENT_SPECS.universal`). */
export const UNIVERSAL_AGENT_ID = "universal";

/** Host coding agent implied by the environment, mapped to Skills CLI agent ids. */
export function hostAgentsFromEnv(env: NodeJS.ProcessEnv): string[] {
  const present = (key: string) => {
    const value = env[key];
    return value !== undefined && value.trim() !== "";
  };
  const hasPrefix = (prefix: string) =>
    Object.keys(env).some((key) => key.toUpperCase().startsWith(prefix));
  const hosts: string[] = [];
  if (present("CLAUDECODE") || hasPrefix("CLAUDE_CODE")) hosts.push("claude-code");
  if (hasPrefix("CODEX_")) hosts.push("codex");
  if (hasPrefix("OPENCODE") || env["AI_AGENT"]?.trim().toLowerCase() === "opencode")
    hosts.push("opencode");
  if (hasPrefix("COPILOT_")) hosts.push("github-copilot");
  return hosts;
}

/** Bounded non-interactive fallback: universal target plus any host agent. Never bare `-y`. */
export function fallbackAgents(env: NodeJS.ProcessEnv = process.env): string[] {
  return [...new Set([UNIVERSAL_AGENT_ID, ...hostAgentsFromEnv(env)])];
}

/**
 * Agents for a non-interactive install: replay the stored picks plus the
 * universal target (so the canonical copy exists), or the bounded fallback.
 */
export function nonInteractiveAgents(
  stored: readonly string[] | undefined,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const valid = (stored ?? []).filter(isValidAgentId);
  if (valid.length === 0) return fallbackAgents(env);
  return [...new Set([...valid, UNIVERSAL_AGENT_ID])];
}

/**
 * On Windows, prefer spawning `process.execPath` with the `npm-cli.js`/`npx-cli.js`
 * shipped next to the npm shim found on PATH (or next to node). Returns null when
 * a shim exists on PATH without its script (e.g. a stub) or no script is found, in
 * which case the caller falls back to `<name>.cmd` with a shell — never interpolated.
 */
export function windowsNpmScriptPath(
  name: string,
  pathEntries: readonly string[],
  execPath: string = process.execPath
): string | null {
  for (const entry of pathEntries) {
    const trimmed = entry.trim().replace(/^"|"$/g, "");
    if (trimmed === "") continue;
    if (!existsSync(join(trimmed, `${name}.cmd`))) continue;
    const candidate = join(trimmed, "node_modules", "npm", "bin", `${name}-cli.js`);
    return existsSync(candidate) ? candidate : null;
  }
  const candidate = join(dirname(execPath), "node_modules", "npm", "bin", `${name}-cli.js`);
  return existsSync(candidate) ? candidate : null;
}

/**
 * Invocation for npm/npx. POSIX spawns through PATH without a shell. Windows uses
 * node's own npm/npx entry script when present (spaces in paths are safe), and
 * only falls back to `<name>.cmd` with `shell: true` when every arg is validated
 * by the caller (spawn helpers refuse shell-unsafe args outright).
 */
export function executableInvocation(
  name: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  options: {
    env?: NodeJS.ProcessEnv | undefined;
    execPath?: string | undefined;
    pathEntries?: readonly string[] | undefined;
  } = {}
): CommandInvocation {
  if (platform !== "win32") return { command: name, args: [...args], shell: false };
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const entries =
    options.pathEntries ??
    (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter((entry) => entry !== "");
  const script = windowsNpmScriptPath(name, entries, execPath);
  if (script !== null) return { command: execPath, args: [script, ...args], shell: false };
  return { command: `${name}.cmd`, args: [...args], shell: true };
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const spawnOptions = (env: NodeJS.ProcessEnv | undefined, shell: boolean) => ({
  env: env ?? process.env,
  shell,
  windowsHide: true,
});

export const SHELL_UNSAFE_MESSAGE =
  "Refusing to run through a shell with whitespace or quotes in arguments. Install Node.js/npm in a supported layout and retry.";

/** Refuse shell interpolation entirely when an arg cannot be passed safely. */
function shellUnsafe(invocation: CommandInvocation): boolean {
  return (
    invocation.shell &&
    (invocation.args.some((arg) => /[\s"]/.test(arg)) || /["\r\n]/.test(invocation.command))
  );
}

export interface RunInvocationOptions {
  env?: NodeJS.ProcessEnv | undefined;
  timeoutMs?: number | undefined;
  killGraceMs?: number | undefined;
}

/** Arm SIGTERM-then-SIGKILL timeout timers for a child; returns a disarm function. */
function armTimeout(
  child: ChildProcess,
  options: RunInvocationOptions,
  onTimeout: () => void
): () => void {
  if (options.timeoutMs === undefined) return () => undefined;
  let timedOut = false;
  const termTimer = setTimeout(() => {
    timedOut = true;
    onTimeout();
    child.kill("SIGTERM");
    const killTimer = setTimeout(() => child.kill("SIGKILL"), options.killGraceMs ?? 5000);
    killTimer.unref?.();
  }, options.timeoutMs);
  termTimer.unref?.();
  return () => {
    clearTimeout(termTimer);
    return timedOut;
  };
}

export function runInvocationCapture(
  invocation: CommandInvocation,
  options: RunInvocationOptions = {}
): Promise<RunResult> {
  if (shellUnsafe(invocation))
    return Promise.resolve({ code: 1, stdout: "", stderr: SHELL_UNSAFE_MESSAGE });
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(invocation.command, invocation.args, {
        ...spawnOptions(options.env, invocation.shell),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({ code: 1, stdout: "", stderr: "Failed to start the command." });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-65536);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-65536);
    });
    const disarm = armTimeout(child, options, () => {
      timedOut = true;
    });
    let settled = false;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      disarm();
      resolve({ code: timedOut ? 124 : code, stdout, stderr });
    };
    child.on("error", () => done(1));
    child.on("close", (code) => done(code ?? 1));
  });
}

export function runInvocationInherit(
  invocation: CommandInvocation,
  options: RunInvocationOptions & {
    input?: NodeJS.ReadableStream | undefined;
  } = {}
): Promise<number> {
  if (shellUnsafe(invocation)) {
    process.stderr.write(`${SHELL_UNSAFE_MESSAGE}\n`);
    return Promise.resolve(1);
  }
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(invocation.command, invocation.args, {
        ...spawnOptions(options.env, invocation.shell),
        stdio: [options.input ? "pipe" : "inherit", "inherit", "inherit"],
      });
    } catch {
      resolve(1);
      return;
    }
    let timedOut = false;
    const disarm = armTimeout(child, options, () => {
      timedOut = true;
    });
    let settled = false;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      disarm();
      resolve(timedOut ? 124 : code);
    };
    child.on("error", () => done(1));
    child.on("close", (code) => done(code ?? 1));
  });
}

/**
 * Base `skills add` flags, identical across the sibling CLIs — change here only.
 * Agent selection is delegated to the Skills CLI: interactive runs show its
 * picker, non-interactive runs pass the stored agents (or none) with `-y`.
 * `--copy` so the installed skill survives the package being replaced on update.
 */
export const SKILL_ADD_BASE_FLAGS = ["-g", "--skill", "*", "--copy", "--no-telemetry"] as const;

/** Flags for `skills remove`, identical across the sibling CLIs — change here only. */
export const SKILL_REMOVE_FLAGS = ["-g", "-y", "--no-telemetry"] as const;

export interface SkillInstallArgsOptions {
  interactive?: boolean;
  agents?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

/**
 * `skills add`: interactive shows the picker (no `--agent`, no `-y`); non-interactive
 * always passes a bounded `--agent` list (stored picks + universal, or the bounded
 * fallback) with `-y` — never bare `-y`, never `'*'`.
 */
export function skillInstallArgs(
  skillDirectory: string = bundledSkillDirectory(),
  options: SkillInstallArgsOptions = {}
): string[] {
  const base = [
    "--yes",
    `skills@${SKILLS_CLI_VERSION}`,
    "add",
    skillDirectory,
    ...SKILL_ADD_BASE_FLAGS,
  ];
  if (options.interactive === true) return base;
  const agents = nonInteractiveAgents(options.agents, options.env ?? process.env);
  return [...base, "--agent", ...agents, "-y"];
}

/** Non-interactive global removal of this skill, per `skills remove --help`. */
export function skillRemoveArgs(): string[] {
  return ["--yes", `skills@${SKILLS_CLI_VERSION}`, "remove", SKILL_NAME, ...SKILL_REMOVE_FLAGS];
}

export interface SkillInstallResult {
  ok: boolean;
  version: string;
  agents: string[];
  installed: boolean;
}

interface SkillCommandOptions {
  directory?: string;
  json?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform;
  interactive?: boolean | undefined;
  stdinIsTTY?: boolean | undefined;
  stdoutIsTTY?: boolean | undefined;
}

async function runSkillsCli(args: string[], options: SkillCommandOptions): Promise<number> {
  const invocation = executableInvocation("npx", args, options.platform, { env: options.env });
  if (options.json) {
    const result = await runInvocationCapture(invocation, {
      env: options.env,
      timeoutMs: SKILLS_CLI_TIMEOUT_MS,
    });
    if (result.code !== 0 && result.stderr) process.stderr.write(result.stderr);
    return result.code;
  }
  return runInvocationInherit(invocation, {
    env: options.env,
    timeoutMs: SKILLS_CLI_TIMEOUT_MS,
  });
}

function skillInstallIsInteractive(options: SkillCommandOptions, env: NodeJS.ProcessEnv): boolean {
  if (options.interactive !== undefined) return options.interactive;
  if (env[SKILL_NONINTERACTIVE_ENV] === "1") return false;
  const stdinIsTTY = options.stdinIsTTY ?? Boolean(process.stdin.isTTY);
  const stdoutIsTTY = options.stdoutIsTTY ?? Boolean(process.stdout.isTTY);
  return stdinIsTTY && stdoutIsTTY;
}

/**
 * Install the bundled skill for the agents the user picks (interactive) or the
 * previously picked agents (non-interactive). The Skills CLI can exit 0 after a
 * picker cancel while installing nothing, so the lock entry is snapshotted first
 * and the install only counts as landed when this product's entry is new or
 * changed. `lastSelectedAgents` is stored only when it changed during this run.
 */
export async function installSkill(options: SkillCommandOptions = {}): Promise<SkillInstallResult> {
  const version = cliVersion();
  const env = options.env ?? process.env;
  const interactive = skillInstallIsInteractive(options, env);
  const previous =
    options.directory === undefined ? null : await readSkillPreference(options.directory);
  const storedAgents = (previous?.agents ?? []).filter(isValidAgentId);
  const before = await readSkillLockSnapshot(env);
  const args = skillInstallArgs(undefined, {
    interactive,
    agents: interactive ? undefined : storedAgents,
    env,
  });
  const code = await runSkillsCli(args, options);
  if (code !== 0) return { ok: false, version, agents: [], installed: false };
  const after = await readSkillLockSnapshot(env);
  if (interactive && !lockEntryChanged(before.entry, after.entry))
    return { ok: false, version, agents: [], installed: false };
  const changed = !sameAgentList(before.agents, after.agents);
  const agents = changed ? (after.agents ?? []) : [];
  if (options.directory !== undefined) {
    try {
      await writeSkillPreference(options.directory, "installed", version, new Date(), agents);
    } catch {
      return { ok: false, version, agents, installed: false };
    }
  }
  return { ok: true, version, agents, installed: true };
}

/** Remove the skill user-wide. On success the preference becomes `declined` with no agents. */
export async function removeSkill(options: SkillCommandOptions = {}): Promise<SkillInstallResult> {
  const version = cliVersion();
  const code = await runSkillsCli(skillRemoveArgs(), options);
  if (code !== 0) return { ok: false, version, agents: [], installed: true };
  if (options.directory !== undefined) {
    try {
      await writeSkillPreference(options.directory, "declined", version);
    } catch {
      return { ok: false, version, agents: [], installed: true };
    }
  }
  return { ok: true, version, agents: [], installed: false };
}

export interface SkillPromptGateInput {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  hasStoredPreference: boolean;
}

const promptExcludedCommands = new Set(["skill", "update", "help"]);
const promptExcludedTokens = new Set(["--json", "--help", "-h", "--version", "-v"]);
const promptOptOutValues = new Set(["1", "true", "yes"]);
const agentEnvExact = new Set([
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
]);
const agentEnvPrefixes = ["CLAUDE_CODE", "CODEX_", "OPENCODE", "AIDER_"];

/** Env vars that betray a command running inside a coding agent (even under a PTY). */
export function runsInsideCodingAgent(env: NodeJS.ProcessEnv): boolean {
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (agentEnvExact.has(upper) || agentEnvPrefixes.some((prefix) => upper.startsWith(prefix)))
      return true;
  }
  return false;
}

/**
 * First-run prompt gate: only a human at a terminal, only once, never inside a
 * coding agent, never in CI, never for `--json`/`--help`/`--version`, `skill …`,
 * `update`, `server stop`-type commands or internal entry points.
 */
export function shouldPromptForSkillInstall(input: SkillPromptGateInput): boolean {
  if (input.hasStoredPreference) return false;
  const optOut = input.env[NO_SKILL_PROMPT_ENV]?.trim().toLowerCase();
  if (optOut !== undefined && promptOptOutValues.has(optOut)) return false;
  if (input.env["CI"] !== undefined) return false;
  if (runsInsideCodingAgent(input.env)) return false;
  if (!input.stdinIsTTY || !input.stdoutIsTTY) return false;
  let command: string | undefined;
  const positionals: string[] = [];
  for (const token of input.args) {
    if (token === "--") break;
    if (
      promptExcludedTokens.has(token) ||
      token.startsWith("--json=") ||
      token.startsWith("--help=")
    )
      return false;
    if (token.startsWith("--runnel-")) return false;
    if (!token.startsWith("-")) {
      positionals.push(token);
      command ??= token;
    }
  }
  if (command === undefined || promptExcludedCommands.has(command)) return false;
  if (positionals[0] === "server" && positionals[1] === "stop") return false;
  return true;
}

export interface SkillPromptOptions {
  args?: readonly string[];
  env?: NodeJS.ProcessEnv;
  stdin?: NodeJS.ReadableStream;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  promptTimeoutMs?: number | undefined;
}

type PromptAnswer = { kind: "line"; value: string } | { kind: "eof" } | { kind: "timeout" };

function readAnswer(
  stdin: NodeJS.ReadableStream,
  timeoutMs: number = SKILL_PROMPT_TIMEOUT_MS
): Promise<PromptAnswer> {
  return new Promise((resolve) => {
    const lines = createInterface({ input: stdin, terminal: false });
    let settled = false;
    const timer = setTimeout(() => done({ kind: "timeout" }), timeoutMs);
    timer.unref?.();
    const done = (answer: PromptAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Resolve before closing: close() emits `close` synchronously.
      resolve(answer);
      lines.close();
    };
    lines.once("line", (value) => done({ kind: "line", value }));
    lines.once("close", () => done({ kind: "eof" }));
    lines.once("error", () => done({ kind: "eof" }));
  });
}

/**
 * Ask once after a command finishes. Only an explicit Enter (empty line), `y` or
 * `yes` installs; any other line records `declined`. EOF/Ctrl-D and the 60-second
 * timeout count as no answer: nothing is stored and nothing is installed. A failed
 * install prints a one-line hint, stores nothing and never throws, so the finished
 * command's exit code is untouched.
 */
export async function maybePromptForSkillInstall(
  directory: string,
  options: SkillPromptOptions = {}
): Promise<boolean> {
  try {
    const env = options.env ?? process.env;
    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    const stdin = options.stdin ?? process.stdin;
    const preference = await readSkillPreference(directory);
    if (
      !shouldPromptForSkillInstall({
        args: options.args ?? process.argv.slice(2),
        env,
        stdinIsTTY: options.stdinIsTTY ?? Boolean((stdin as { isTTY?: boolean }).isTTY),
        stdoutIsTTY: options.stdoutIsTTY ?? Boolean((stdout as { isTTY?: boolean }).isTTY),
        hasStoredPreference: preference !== null,
      })
    )
      return false;
    stdout.write(
      "Install the runnel agent skill so your coding agents know how to use runnel? You'll choose which agents next. [Y/n] "
    );
    const answer = await readAnswer(stdin, options.promptTimeoutMs ?? SKILL_PROMPT_TIMEOUT_MS);
    if (answer.kind !== "line") return true;
    const normalized = answer.value.trim().toLowerCase();
    const accepted = normalized === "" || normalized === "y" || normalized === "yes";
    if (!accepted) {
      await writeSkillPreference(directory, "declined").catch(() => undefined);
      return true;
    }
    const result = await installSkill({ directory, env, interactive: true });
    if (!result.ok)
      stderr.write("Tip: run `runnel skill install` later to install the agent skill.\n");
    return true;
  } catch {
    return false;
  }
}
