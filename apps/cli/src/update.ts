import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { daemonCommand, ensureDaemon } from "./daemon-client.js";
import {
  type CommandInvocation,
  cliVersion,
  executableInvocation,
  readSkillPreference,
  runInvocationCapture,
  runInvocationInherit,
  SKILL_NONINTERACTIVE_ENV,
  SKILLS_CLI_TIMEOUT_MS,
} from "./skill.js";

export const RUNNEL_PACKAGE_NAME = "@abijith-suresh/runnel";
/** Per-call subprocess budgets (SIGTERM, then SIGKILL). */
export const NPM_VIEW_TIMEOUT_MS = 120_000;
export const NPM_INSTALL_TIMEOUT_MS = 600_000;
export const VERIFY_TIMEOUT_MS = 60_000;
export type UpdateChannel = "stable" | "dev";
export type InstallMethod = "npm-global" | "unsupported";

export interface UpdateJsonResult {
  ok: boolean;
  channel: UpdateChannel;
  from: string;
  to: string | null;
  updated: boolean;
  skillRefreshed: boolean;
  updateAvailable?: boolean;
  installMethod?: InstallMethod;
  note?: string;
  code?: string;
}
export interface UpdateOutcome {
  result: UpdateJsonResult;
  exitCode: number;
}

/** A prerelease containing `-dev.` tracks the dev channel; anything else is stable. */
export function inferUpdateChannel(version: string): UpdateChannel {
  return version.includes("-dev.") ? "dev" : "stable";
}

export function channelDistTag(channel: UpdateChannel): string {
  return channel === "dev" ? "dev" : "latest";
}

const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function isPlaceholderVersion(version: string): boolean {
  const match = versionPattern.exec(version);
  return match !== null && match[1] === "0" && match[2] === "0" && match[3] === "0";
}

function parseVersion(version: string): {
  core: [number, number, number];
  prerelease: string[];
} | null {
  const match = versionPattern.exec(version.trim());
  if (match === null) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

/** Semver comparison; returns -1, 0 or 1. Unparseable values sort by string. */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null)
    return left.trim() === right.trim() ? 0 : left.trim() < right.trim() ? -1 : 1;
  for (let index = 0; index < 3; index++) {
    const order = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (order !== 0) return order < 0 ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index++) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) < Number(y) ? -1 : 1;
    if (xNumeric) return -1;
    if (yNumeric) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export type UpdateAssessment =
  | { kind: "update" }
  | { kind: "up-to-date" }
  | { kind: "refuse"; code: "no-stable-release" | "downgrade"; message: string };

/**
 * Placeholders (including bare `0.0.0`) are `no-stable-release`. Downgrades are
 * `downgrade`, refused unless an explicit `--channel` asked for that channel.
 */
export function assessUpdateTarget(input: {
  installedVersion: string;
  targetVersion: string;
  explicitChannel: boolean;
}): UpdateAssessment {
  if (isPlaceholderVersion(input.targetVersion))
    return {
      kind: "refuse",
      code: "no-stable-release",
      message: `Refusing to update: ${input.targetVersion} is a placeholder build, not a release.`,
    };
  const order = compareVersions(input.targetVersion, input.installedVersion);
  if (order < 0 && !input.explicitChannel)
    return {
      kind: "refuse",
      code: "downgrade",
      message: `Refusing to downgrade runnel from ${input.installedVersion} to ${input.targetVersion}. Pass --channel to request that channel's release explicitly.`,
    };
  if (order === 0) return { kind: "up-to-date" };
  return { kind: "update" };
}

/** The running package is a global npm install only at `<npm root -g>/<pkg>`. */
export function isGlobalNpmInstall(
  packageRoot: string,
  globalRoot: string,
  packageName: string = RUNNEL_PACKAGE_NAME
): boolean {
  return resolve(packageRoot) === resolve(join(globalRoot, packageName));
}

export function globalPackageRoot(
  globalRoot: string,
  packageName: string = RUNNEL_PACKAGE_NAME
): string {
  return join(globalRoot, packageName);
}

/** Package root of the running CLI: the parent of `dist/`. */
export function runningPackageRoot(moduleUrl: string = import.meta.url): string {
  return dirname(fileURLToPath(new URL("../package.json", moduleUrl)));
}

/**
 * The shim users actually invoke, resolved from the npm global root:
 * `<prefix>/runnel.cmd` on Windows, `<prefix>/bin/runnel` elsewhere.
 */
export function installedShimPath(
  globalRoot: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === "win32") return join(dirname(globalRoot), "runnel.cmd");
  // POSIX npm roots look like `<prefix>/lib/node_modules`; custom roots are
  // treated as a node_modules directory directly under their prefix.
  if (basename(globalRoot) === "node_modules" && basename(dirname(globalRoot)) === "lib")
    return join(dirname(dirname(globalRoot)), "bin", "runnel");
  return join(dirname(globalRoot), "bin", "runnel");
}

/**
 * Invocation for the newly installed CLI. POSIX verifies through the shim users
 * invoke when it exists. Windows always runs the package JS entry through
 * `process.execPath` with no shell (a `.cmd` shim would need one); the shim's
 * existence is checked separately without executing it.
 */
export function updateEntryInvocation(
  args: readonly string[],
  options: {
    platform: NodeJS.Platform;
    shimPath: string;
    useShim: boolean;
    jsBinary: string;
    execPath?: string;
  }
): CommandInvocation {
  if (options.platform === "win32" || !options.useShim)
    return {
      command: options.execPath ?? process.execPath,
      args: [options.jsBinary, ...args],
      shell: false,
    };
  return { command: options.shimPath, args: [...args], shell: false };
}

async function realpathOrResolve(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

async function npmGlobalRoot(
  env: NodeJS.ProcessEnv | undefined,
  platform: NodeJS.Platform
): Promise<string | null> {
  const result = await runInvocationCapture(
    executableInvocation("npm", ["root", "-g"], platform, { env }),
    { env, timeoutMs: NPM_VIEW_TIMEOUT_MS }
  );
  const root = result.stdout.trim();
  return result.code === 0 && root.length > 0 ? root : null;
}

async function fetchTargetVersion(
  channel: UpdateChannel,
  env: NodeJS.ProcessEnv | undefined,
  platform: NodeJS.Platform
): Promise<string | null> {
  const spec = `${RUNNEL_PACKAGE_NAME}@${channelDistTag(channel)}`;
  const result = await runInvocationCapture(
    executableInvocation("npm", ["view", spec, "version"], platform, { env }),
    { env, timeoutMs: NPM_VIEW_TIMEOUT_MS }
  );
  const version = result.stdout.trim();
  // Strict semver validation before the version is ever used in a command.
  return result.code === 0 && parseVersion(version) !== null ? version : null;
}

/** The `bin` entry of the installed package, run through Node so Windows works. */
async function installedBinary(globalRoot: string): Promise<string> {
  const root = globalPackageRoot(globalRoot);
  try {
    const manifest: { bin?: { runnel?: unknown } } = JSON.parse(
      await readFile(join(root, "package.json"), "utf8")
    );
    if (typeof manifest.bin?.runnel === "string" && manifest.bin.runnel.length > 0)
      return join(root, manifest.bin.runnel);
  } catch {
    // Fall through to the conventional layout.
  }
  return join(root, "dist", "cli.js");
}

export interface RunUpdateOptions {
  directory: string;
  installedVersion?: string;
  channel?: UpdateChannel | undefined;
  explicitChannel?: boolean | undefined;
  check?: boolean | undefined;
  json?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  platform?: NodeJS.Platform;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  /** Package root of the running CLI (defaults to this module's package). */
  packageRoot?: string;
  /** Skip the `npm root -g` lookup (tests). */
  globalRoot?: string;
  /** Returns true when a running server was stopped. Defaults to `server stop`. */
  stopServer?: (directory: string) => Promise<boolean>;
  /** Relaunch the background server after a failed install (tests). */
  relaunchServer?: (directory: string) => Promise<boolean>;
  /** CLI entry point of the newly installed package (tests). */
  installedBinaryPath?: string;
  /** Installed shim path override (tests). */
  installedShimPath?: string;
}

async function defaultStopServer(directory: string): Promise<boolean> {
  const status = await daemonCommand(directory, "status");
  if (!status.ok) throw new Error("status failed");
  if (!("running" in status.data) || status.data.running !== true) return false;
  const stopped = await daemonCommand(directory, "stop");
  if (!stopped.ok) throw new Error("stop failed");
  return true;
}

interface DetectedInstall {
  method: InstallMethod;
  globalRoot: string | null;
}

export async function runUpdate(options: RunUpdateOptions): Promise<UpdateOutcome> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const platform = options.platform ?? process.platform;
  const from = options.installedVersion ?? cliVersion();
  const channel = options.channel ?? inferUpdateChannel(from);
  const explicitChannel = options.explicitChannel ?? options.channel !== undefined;
  const check = options.check ?? false;
  const say = (message: string) => {
    if (options.json) stderr.write(`${message}\n`);
    else stdout.write(`${message}\n`);
  };
  const finish = (
    partial: Partial<UpdateJsonResult> & { ok: boolean },
    exitCode: number
  ): UpdateOutcome => ({
    result: {
      channel,
      from,
      to: null,
      updated: false,
      skillRefreshed: false,
      ...partial,
    },
    exitCode,
  });

  // Install-method detection is read-only and also runs for `--check`.
  let detected: DetectedInstall;
  if (options.globalRoot !== undefined) {
    if (options.packageRoot === undefined) {
      detected = { method: "npm-global", globalRoot: options.globalRoot };
    } else {
      const packageRoot = await realpathOrResolve(options.packageRoot);
      const expected = await realpathOrResolve(globalPackageRoot(options.globalRoot));
      detected = {
        method: packageRoot === expected ? "npm-global" : "unsupported",
        globalRoot: options.globalRoot,
      };
    }
  } else {
    const root = await npmGlobalRoot(options.env, platform);
    if (root === null) {
      detected = { method: "unsupported", globalRoot: null };
    } else {
      const packageRoot = await realpathOrResolve(options.packageRoot ?? runningPackageRoot());
      const expected = await realpathOrResolve(globalPackageRoot(root));
      detected = {
        method: packageRoot === expected ? "npm-global" : "unsupported",
        globalRoot: root,
      };
    }
  }
  const unsupportedMessage = `runnel update only works for a global npm install. Run: npm install -g ${RUNNEL_PACKAGE_NAME}@${channelDistTag(channel)}`;
  if (!check && detected.method === "unsupported") {
    stderr.write(`${unsupportedMessage}\n`);
    return finish({ ok: false, code: "unsupported-install" }, 1);
  }

  const target = await fetchTargetVersion(channel, options.env, platform);
  if (target === null) {
    const message = `Cannot look up the ${channel} release of ${RUNNEL_PACKAGE_NAME} with npm. Check your network and npm registry configuration, then retry.`;
    stderr.write(`${message}\n`);
    return finish({ ok: false, code: "update-check-failed" }, 1);
  }

  const assessment = assessUpdateTarget({
    installedVersion: from,
    targetVersion: target,
    explicitChannel,
  });
  const refusalNote =
    assessment.kind === "refuse"
      ? assessment.message
      : detected.method === "unsupported"
        ? `An update would be refused: ${unsupportedMessage}`
        : undefined;

  if (assessment.kind === "refuse") {
    if (check) {
      if (!options.json)
        stdout.write(
          `Installed: ${from}\nAvailable: ${target} (${channel} channel)\nInstall method: ${detected.method}\nNote: ${assessment.message}\n`
        );
      return finish(
        {
          ok: true,
          to: target,
          updateAvailable: false,
          installMethod: detected.method,
          ...(refusalNote === undefined ? {} : { note: refusalNote }),
        },
        0
      );
    }
    stderr.write(`${assessment.message}\n`);
    return finish({ ok: false, to: target, code: assessment.code }, 1);
  }
  if (assessment.kind === "up-to-date") {
    if (!options.json) stdout.write(`runnel ${from} is the latest ${channel} release.\n`);
    return finish(
      check
        ? { ok: true, to: target, updateAvailable: false, installMethod: detected.method }
        : { ok: true, to: target },
      0
    );
  }
  if (check) {
    if (!options.json)
      stdout.write(
        `Installed: ${from}\nAvailable: ${target} (${channel} channel)\nUpdate available: run \`runnel update\` to install ${target}.\nInstall method: ${detected.method}\n${refusalNote === undefined ? "An update would proceed.\n" : `Note: ${refusalNote}\n`}`
      );
    return finish(
      {
        ok: true,
        to: target,
        updateAvailable: true,
        installMethod: detected.method,
        ...(refusalNote === undefined ? {} : { note: refusalNote }),
      },
      0
    );
  }

  const globalRoot = detected.globalRoot ?? "";
  const installedJsBinary = options.installedBinaryPath ?? (await installedBinary(globalRoot));
  let wasRunning = false;

  // Recovery for a failed install/verify: never leave the server silently stopped.
  // The installed files may already be the new version, so say exactly that and
  // always print the rollback command for the previously installed version.
  const failWithRecovery = async (
    headline: string,
    code: "install-failed" | "verify-failed"
  ): Promise<UpdateOutcome> => {
    const installedCheck = await runInvocationCapture(
      { command: process.execPath, args: [installedJsBinary, "--version"], shell: false },
      { env: options.env, timeoutMs: VERIFY_TIMEOUT_MS }
    );
    const answers = installedCheck.code === 0;
    let relaunched = false;
    if (answers && wasRunning) {
      try {
        relaunched = await (options.relaunchServer ?? ensureDaemon)(options.directory);
      } catch {
        relaunched = false;
      }
    }
    const recovery =
      `Recovery: the installed files may already be the new version. ` +
      `To roll back, run \`npm install -g ${RUNNEL_PACKAGE_NAME}@${from}\`; ` +
      `to retry the update instead, fix the cause and run \`runnel update\` again.` +
      (relaunched ? ` The background server was restarted.` : "");
    stderr.write(`${headline} ${recovery}\n`);
    return finish({ ok: false, to: target, code }, 1);
  };

  // 1. Stop the background server gracefully through its existing stop path.
  //    A foreground instance we cannot stop refuses the update before any file changes.
  try {
    wasRunning = await (options.stopServer ?? defaultStopServer)(options.directory);
    if (wasRunning) say("Stopping the Runnel server before updating.");
  } catch {
    stderr.write(
      "Cannot stop the Runnel server (it may already be running in the foreground). Stop it with Ctrl+C there, then run update again. No files were changed.\n"
    );
    return finish({ ok: false, to: target, code: "stop-failed" }, 1);
  }

  // 2. Install the exact target. Text mode inherits stdio; JSON mode captures and
  //    drains npm's output so our stdout stays a single JSON object.
  const spec = `${RUNNEL_PACKAGE_NAME}@${target}`;
  say(`Updating runnel ${from} → ${target} (${channel} channel)…`);
  const installInvocation = executableInvocation("npm", ["install", "-g", spec], platform, {
    env: options.env,
  });
  let installCode: number;
  try {
    if (options.json) {
      const captured = await runInvocationCapture(installInvocation, {
        env: options.env,
        timeoutMs: NPM_INSTALL_TIMEOUT_MS,
      });
      installCode = captured.code;
      if (installCode !== 0 && captured.stderr.trim() !== "") stderr.write(captured.stderr);
    } else {
      installCode = await runInvocationInherit(installInvocation, {
        env: options.env,
        timeoutMs: NPM_INSTALL_TIMEOUT_MS,
      });
    }
  } catch {
    // A spawn failure after the server stopped must still recover it below.
    installCode = 1;
  }
  if (installCode !== 0)
    return failWithRecovery(`Failed to install ${spec}. Runnel was not updated.`, "install-failed");

  // 3. Verify in a new process: through the installed shim on POSIX, and through
  //    the package JS entry under node on Windows (no shell; see the helper).
  const shim =
    options.installedShimPath ?? (globalRoot === "" ? "" : installedShimPath(globalRoot, platform));
  const useShim = shim !== "" && existsSync(shim);
  const entryInvocation = (args: string[]) =>
    updateEntryInvocation(args, {
      platform,
      shimPath: shim,
      useShim,
      jsBinary: installedJsBinary,
    });
  let verified: Awaited<ReturnType<typeof runInvocationCapture>>;
  try {
    verified = await runInvocationCapture(entryInvocation(["--version"]), {
      env: options.env,
      timeoutMs: VERIFY_TIMEOUT_MS,
    });
  } catch {
    verified = { code: 1, stdout: "", stderr: "" };
  }
  if (verified.code !== 0 || verified.stdout.trim() !== target)
    return failWithRecovery(
      `Installed ${spec} but the new \`runnel\` binary did not report ${target}. Run \`runnel --version\` to check the install.`,
      "verify-failed"
    );

  // 4. Refresh the agent skill with the NEW binary when it was installed.
  //    A failed refresh warns but does not fail the update.
  let skillRefreshed = false;
  const preference = await readSkillPreference(options.directory);
  if (preference?.choice === "installed") {
    const refreshEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
    refreshEnv[SKILL_NONINTERACTIVE_ENV] = "1";
    const refreshInvocation = entryInvocation(["skill", "install"]);
    let refreshCode: number;
    try {
      refreshCode = options.json
        ? (
            await runInvocationCapture(refreshInvocation, {
              env: refreshEnv,
              timeoutMs: SKILLS_CLI_TIMEOUT_MS,
            })
          ).code
        : await runInvocationInherit(refreshInvocation, {
            env: refreshEnv,
            timeoutMs: SKILLS_CLI_TIMEOUT_MS,
          });
    } catch {
      refreshCode = 1;
    }
    skillRefreshed = refreshCode === 0;
    if (!skillRefreshed)
      stderr.write(
        "Warning: the agent skill could not be refreshed for the new version. Run `runnel skill install` to retry.\n"
      );
  }

  // 5. Report.
  say(`Updated runnel ${from} → ${target} (${channel} channel).`);
  return finish({ ok: true, to: target, updated: true, skillRefreshed }, 0);
}
