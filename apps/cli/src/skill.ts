import { lstat, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { getAgentSkillPath } from "./agent-help.js";
import { readBoundedFile, writeFileAtomic } from "./files.js";
import { packageVersion } from "./paths.js";
import { npmInvocation, run } from "./subprocess.js";

/** Pinned Vercel Skills CLI release used for every skill install and removal. */
export const skillsCliVersion = "1.11.0";
const skillName = "runnel";
/** Set by `runnel update` so the refreshed skill replays stored agents instead of prompting. */
export const nonInteractiveSkillEnv = "RUNNEL_SKILL_INSTALL_NONINTERACTIVE";
export const skillsCliTimeoutMs = 300_000;

export interface SkillPreference {
  choice: "installed" | "declined";
  version: string;
  at: string;
  agents?: string[];
}

/** Skills CLI agent ids look like `claude-code`. */
const isAgentId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 && /^[a-z0-9][a-z0-9-]*$/.test(value);

const agentIds = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter(isAgentId))] : [];

export function cliVersion(): string {
  try {
    return packageVersion();
  } catch {
    return "unknown";
  }
}

const installedSkillDirectory = (home: string) => join(home, ".agents", "skills", skillName);

function isSkillPreference(value: unknown): value is SkillPreference {
  if (typeof value !== "object" || value === null) return false;
  const { choice, version, at, agents, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    (choice === "installed" || choice === "declined") &&
    typeof version === "string" &&
    version !== "" &&
    typeof at === "string" &&
    !Number.isNaN(Date.parse(at)) &&
    (agents === undefined || (Array.isArray(agents) && agents.every(isAgentId)))
  );
}

/**
 * The stored choice from `preferences.json`, or null when missing or unreadable. It lives apart
 * from the catalog so an older Runnel that does not know it never fails to decode its catalog.
 */
export async function readSkillPreference(directory: string): Promise<SkillPreference | null> {
  try {
    const parsed: unknown = JSON.parse(
      (await readBoundedFile(join(directory, "preferences.json"), 65536)).toString("utf8")
    );
    if (typeof parsed !== "object" || parsed === null) return null;
    const { skill, ...rest } = parsed as Record<string, unknown>;
    return Object.keys(rest).length === 0 && isSkillPreference(skill) ? skill : null;
  } catch {
    return null;
  }
}

/** `agents` is stored only when given; an empty list means none were picked. */
export async function writeSkillPreference(
  directory: string,
  choice: SkillPreference["choice"],
  version: string = cliVersion(),
  at: Date = new Date(),
  agents?: string[]
): Promise<void> {
  const skill: SkillPreference = {
    choice,
    version,
    at: at.toISOString(),
    ...(agents === undefined ? {} : { agents }),
  };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFileAtomic(
    join(directory, "preferences.json"),
    `${JSON.stringify({ skill }, null, 2)}\n`
  );
}

async function sameTree(expected: string, actual: string): Promise<boolean> {
  const [left, right] = await Promise.all([
    readdir(expected, { recursive: true }),
    readdir(actual, { recursive: true }),
  ]);
  left.sort();
  right.sort();
  if (left.length === 0 || left.join("\0") !== right.join("\0")) return false;
  for (const entry of left) {
    const [a, b] = await Promise.all([stat(join(expected, entry)), stat(join(actual, entry))]);
    if (a.isDirectory() !== b.isDirectory()) return false;
    if (
      a.isFile() &&
      !(await readFile(join(expected, entry))).equals(await readFile(join(actual, entry)))
    )
      return false;
  }
  return true;
}

/** Installed means the files are on disk; a stored preference alone is not proof. */
export async function getSkillStatus(directory: string, home: string = homedir()) {
  const preference = await readSkillPreference(directory);
  const version = cliVersion();
  const recorded = preference?.choice === "installed" ? preference.version : null;
  const path = installedSkillDirectory(home);
  const installed = await lstat(join(path, "SKILL.md")).then(
    (info) => info.isFile(),
    () => false
  );
  return {
    installed,
    skillVersion: recorded,
    cliVersion: version,
    upToDate: recorded === null ? null : recorded === version,
    preference,
    agents: preference?.agents ?? [],
    matchesBundled:
      installed && (await sameTree(dirname(getAgentSkillPath()), path).catch(() => false)),
    path,
  };
}

/** The Skills CLI global lock, resolved exactly as `skills@1.11.0` resolves it. */
export function skillLockPath(env: NodeJS.ProcessEnv = process.env): string {
  const state = env["XDG_STATE_HOME"];
  if (state) return join(state, "skills", ".skill-lock.json");
  return join(env["HOME"] || env["USERPROFILE"] || homedir(), ".agents", ".skill-lock.json");
}

/** Key order is not a change: skills >= 1.10 re-sorts the lock even when the picker is cancelled. */
const sortedJson = (value: unknown): string | undefined =>
  value === undefined
    ? undefined
    : JSON.stringify(value, (_key, entry: unknown) =>
        entry !== null && typeof entry === "object" && !Array.isArray(entry)
          ? Object.fromEntries(
              Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            )
          : entry
      );

/**
 * The lock fields an install can change. The Skills CLI exits 0 when its picker is cancelled,
 * so an interactive install counts only when this skill's entry changed.
 */
export async function readSkillLockSnapshot(env: NodeJS.ProcessEnv = process.env) {
  try {
    const lock: unknown = JSON.parse(
      (await readBoundedFile(skillLockPath(env), 1024 * 1024)).toString("utf8")
    );
    if (typeof lock !== "object" || lock === null) throw new Error("Invalid lock");
    const { skills, lastSelectedAgents } = lock as Record<string, unknown>;
    return {
      agents: agentIds(lastSelectedAgents),
      entry: sortedJson(
        typeof skills === "object" && skills !== null
          ? (skills as Record<string, unknown>)[skillName]
          : undefined
      ),
    };
  } catch {
    return { agents: [], entry: undefined };
  }
}

/** Coding agents whose environment variables this process inherited, as Skills CLI agent ids. */
function hostAgents(env: NodeJS.ProcessEnv): string[] {
  const keys = Object.keys(env).map((key) => key.toUpperCase());
  const prefixed = (prefix: string) => keys.some((key) => key.startsWith(prefix));
  const hosts: string[] = [];
  if (env["CLAUDECODE"]?.trim() || prefixed("CLAUDE_CODE")) hosts.push("claude-code");
  if (prefixed("CODEX_")) hosts.push("codex");
  if (prefixed("OPENCODE") || env["AI_AGENT"]?.trim().toLowerCase() === "opencode")
    hosts.push("opencode");
  if (prefixed("COPILOT_")) hosts.push("github-copilot");
  return hosts;
}

/**
 * `skills add` arguments. Interactive installs show the Skills CLI picker. Non-interactive installs
 * name their agents, the stored picks or else the host agent, always with the universal location
 * so the canonical copy exists; never a bare `-y` or `*`. `--copy` keeps the skill when an update
 * replaces this package.
 */
export function skillInstallArgs(
  skillDirectory: string,
  options: { interactive?: boolean; agents?: string[]; env?: NodeJS.ProcessEnv } = {}
): string[] {
  const base = [
    "--yes",
    `skills@${skillsCliVersion}`,
    "add",
    skillDirectory,
    "-g",
    "--skill",
    "*",
    "--copy",
    "--no-telemetry",
  ];
  if (options.interactive) return base;
  const stored = options.agents ?? [];
  const agents =
    stored.length > 0
      ? [...new Set([...stored, "universal"])]
      : [...new Set(["universal", ...hostAgents(options.env ?? process.env)])];
  return [...base, "--agent", ...agents, "-y"];
}

export const skillRemoveArgs = (): string[] => [
  "--yes",
  `skills@${skillsCliVersion}`,
  "remove",
  skillName,
  "-g",
  "-y",
  "--no-telemetry",
];

async function runSkillsCli(args: string[], env: NodeJS.ProcessEnv, json: boolean) {
  const result = await run(npmInvocation("npx", args, process.platform, env), {
    env,
    timeoutMs: skillsCliTimeoutMs,
    inherit: !json,
  });
  if (result.code !== 0 && result.stderr) process.stderr.write(result.stderr);
  return result.code === 0;
}

export interface SkillOutcome {
  ok: boolean;
  version: string;
  agents: string[];
  installed: boolean;
}

/**
 * Install the bundled skill. Agents picked during this run are stored with the preference; an
 * unchanged `lastSelectedAgents` is stale and stores none.
 */
export async function installSkill(options: {
  directory: string;
  json?: boolean | undefined;
  env?: NodeJS.ProcessEnv;
  interactive?: boolean;
}): Promise<SkillOutcome> {
  const version = cliVersion();
  const env = options.env ?? process.env;
  const interactive =
    options.interactive ??
    (env[nonInteractiveSkillEnv] !== "1" &&
      Boolean(process.stdin.isTTY) &&
      Boolean(process.stdout.isTTY));
  const failed = { ok: false, version, agents: [], installed: false };
  const before = await readSkillLockSnapshot(env);
  const args = skillInstallArgs(dirname(getAgentSkillPath()), {
    interactive,
    agents: interactive ? [] : ((await readSkillPreference(options.directory))?.agents ?? []),
    env,
  });
  if (!(await runSkillsCli(args, env, options.json ?? false))) return failed;
  const after = await readSkillLockSnapshot(env);
  if (interactive && before.entry === after.entry) return failed;
  const agents = before.agents.join() === after.agents.join() ? [] : after.agents;
  try {
    await writeSkillPreference(options.directory, "installed", version, new Date(), agents);
  } catch {
    return { ...failed, agents };
  }
  return { ok: true, version, agents, installed: true };
}

/** Remove the skill user-wide and record the choice as declined. */
export async function removeSkill(options: {
  directory: string;
  json?: boolean | undefined;
}): Promise<SkillOutcome> {
  const version = cliVersion();
  const failed = { ok: false, version, agents: [], installed: true };
  if (!(await runSkillsCli(skillRemoveArgs(), process.env, options.json ?? false))) return failed;
  try {
    await writeSkillPreference(options.directory, "declined", version);
  } catch {
    return failed;
  }
  return { ok: true, version, agents: [], installed: false };
}

/** `runnel skill install | remove | status`. */
export async function skillCommand(
  action: "install" | "remove" | "status",
  directory: string,
  json: boolean
): Promise<number> {
  const write = (text: string) => process.stdout.write(text);
  if (action === "status") {
    const status = await getSkillStatus(directory);
    if (json) {
      write(`${JSON.stringify({ ok: true, ...status })}\n`);
      return 0;
    }
    write(
      status.installed
        ? `Runnel agent skill: installed at ${status.path} (skill ${status.skillVersion ?? "unknown"}, CLI ${status.cliVersion})\n`
        : "Runnel agent skill: not installed\n"
    );
    write(
      status.agents.length > 0
        ? `Agents: ${status.agents.join(", ")}\n`
        : "Agents: none recorded. You choose them when you run `runnel skill install`.\n"
    );
    if (status.installed)
      write(
        status.matchesBundled
          ? "Bundled copy: matches this CLI version.\n"
          : "Bundled copy: differs from this CLI version. Run `runnel skill install` to refresh it.\n"
      );
    write(
      status.preference === null
        ? "Preference: none recorded. Run `runnel skill install` to install it.\n"
        : `Preference: ${status.preference.choice} (CLI ${status.preference.version}, ${status.preference.at})\n`
    );
    if (status.installed && status.upToDate === false)
      write(
        "Installed skill version differs from the CLI. Run `runnel skill install` to refresh it.\n"
      );
    return 0;
  }
  const { ok, installed, version, agents } =
    action === "install"
      ? await installSkill({ directory, json })
      : await removeSkill({ directory, json });
  if (json)
    write(
      `${JSON.stringify({ ok, installed, version, agents, ...(ok ? {} : { code: `skill-${action}-failed` }) })}\n`
    );
  else if (!ok)
    process.stderr.write(
      action === "install"
        ? "Cannot install the runnel agent skill. Check that npx is available and you are online, then run `runnel skill install` again.\n"
        : "Cannot remove the runnel agent skill. Run `runnel skill remove` again.\n"
    );
  else
    write(
      action === "install"
        ? `Installed the runnel agent skill (CLI ${version}).\n`
        : "Removed the runnel agent skill.\n"
    );
  return ok ? 0 : 1;
}

const agentVariables = new Set([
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
const agentPrefixes = ["CLAUDE_CODE", "CODEX_", "OPENCODE", "AIDER_"];

/**
 * Only a person at a terminal is asked: never in CI, inside a coding agent (even under a PTY),
 * after opting out, or for help, version, `--json`, `skill`, `update`, `server stop` and internal
 * entry points.
 */
export function shouldPromptForSkillInstall(input: {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}): boolean {
  if (!input.stdinIsTTY || !input.stdoutIsTTY || input.env["CI"] !== undefined) return false;
  const optOut = input.env["RUNNEL_NO_SKILL_PROMPT"]?.trim().toLowerCase();
  if (optOut === "1" || optOut === "true" || optOut === "yes") return false;
  for (const key of Object.keys(input.env)) {
    const upper = key.toUpperCase();
    if (agentVariables.has(upper) || agentPrefixes.some((prefix) => upper.startsWith(prefix)))
      return false;
  }
  const positionals: string[] = [];
  for (const token of input.args) {
    if (token === "--") break;
    if (
      ["--json", "--help", "-h", "--version", "-v"].includes(token) ||
      token.startsWith("--json=") ||
      token.startsWith("--help=") ||
      token.startsWith("--runnel-")
    )
      return false;
    if (!token.startsWith("-")) positionals.push(token);
  }
  const [command, action] = positionals;
  return (
    command !== undefined &&
    !["skill", "update", "help"].includes(command) &&
    !(command === "server" && action === "stop")
  );
}

/** A line, or undefined for EOF, a stream error or the timeout. */
function readAnswer(stdin: NodeJS.ReadableStream, timeoutMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const lines = createInterface({ input: stdin, terminal: false });
    const done = (answer: string | undefined) => {
      clearTimeout(timer);
      // Resolve before closing: close() emits `close` synchronously.
      resolve(answer);
      lines.close();
    };
    const timer = setTimeout(() => done(undefined), timeoutMs);
    timer.unref();
    lines.once("line", done);
    lines.once("close", () => done(undefined));
    lines.once("error", () => done(undefined));
  });
}

/**
 * Ask once, after a successful command. Enter, `y` or `yes` installs; any other line records
 * `declined`; EOF and the 60-second timeout store nothing. Never throws, so the finished command's
 * exit code stands. Returns whether the question was asked.
 */
export async function maybePromptForSkillInstall(
  directory: string,
  options: {
    args?: readonly string[];
    env?: NodeJS.ProcessEnv;
    stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
    stdout?: NodeJS.WritableStream & { isTTY?: boolean };
    stderr?: NodeJS.WritableStream;
    stdinIsTTY?: boolean;
    stdoutIsTTY?: boolean;
    promptTimeoutMs?: number;
  } = {}
): Promise<boolean> {
  try {
    const env = options.env ?? process.env;
    const stdin = options.stdin ?? process.stdin;
    const stdout = options.stdout ?? process.stdout;
    if (
      !shouldPromptForSkillInstall({
        args: options.args ?? process.argv.slice(2),
        env,
        stdinIsTTY: options.stdinIsTTY ?? Boolean(stdin.isTTY),
        stdoutIsTTY: options.stdoutIsTTY ?? Boolean(stdout.isTTY),
      }) ||
      (await readSkillPreference(directory)) !== null
    )
      return false;
    stdout.write(
      "Install the runnel agent skill so your coding agents know how to use runnel? You'll choose which agents next. [Y/n] "
    );
    const answer = await readAnswer(stdin, options.promptTimeoutMs ?? 60_000);
    if (answer === undefined) return true;
    if (!["", "y", "yes"].includes(answer.trim().toLowerCase())) {
      await writeSkillPreference(directory, "declined").catch(() => undefined);
      return true;
    }
    if (!(await installSkill({ directory, env, interactive: true })).ok)
      (options.stderr ?? process.stderr).write(
        "Tip: run `runnel skill install` later to install the agent skill.\n"
      );
    return true;
  } catch {
    return false;
  }
}
