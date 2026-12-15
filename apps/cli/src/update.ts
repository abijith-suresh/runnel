import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { daemonCommand, ensureDaemon } from "./daemon-client.js";
import { catalogDirectory, invalidPathMessage } from "./paths.js";
import {
  cliVersion,
  nonInteractiveSkillEnv,
  readSkillPreference,
  skillsCliTimeoutMs,
} from "./skill.js";
import { type Invocation, npmInvocation, type RunResult, run } from "./subprocess.js";

const packageName = "@abijith-suresh/runnel";
const npmQueryTimeoutMs = 120_000;
const npmInstallTimeoutMs = 600_000;
const verifyTimeoutMs = 60_000;

export type UpdateChannel = "stable" | "dev";

export interface UpdateResult {
  ok: boolean;
  channel: UpdateChannel;
  from: string;
  to: string | null;
  updated: boolean;
  skillRefreshed: boolean;
  updateAvailable?: boolean;
  installMethod?: "npm-global" | "unsupported";
  note?: string;
  code?: string;
}

const distTag = (channel: UpdateChannel) => (channel === "dev" ? "dev" : "latest");

const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** `0.0.0` builds are unreleased placeholders, never an update target. */
export const isPlaceholderVersion = (version: string): boolean =>
  /^0\.0\.0(?:[-+]|$)/.test(version);

/** Semver precedence: -1, 0 or 1. An unparseable version sorts as 0.0.0. */
export function compareVersions(left: string, right: string): number {
  const parse = (version: string) => {
    const [, major, minor, patch, prerelease] = versionPattern.exec(version) ?? [];
    return {
      core: [major, minor, patch].map((part) => Number(part ?? 0)),
      prerelease: prerelease === undefined ? [] : prerelease.split("."),
    };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index++) {
    const order = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (order !== 0) return Math.sign(order);
  }
  // A release sorts after its prereleases.
  if (a.prerelease.length === 0 || b.prerelease.length === 0)
    return Math.sign(b.prerelease.length - a.prerelease.length);
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) < Number(y) ? -1 : 1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

const canonical = (path: string) => realpath(path).catch(() => resolve(path));

/** The shim npm installs: `<prefix>/runnel.cmd` on Windows, `<prefix>/bin/runnel` elsewhere. */
function shimPath(globalRoot: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return join(dirname(globalRoot), "runnel.cmd");
  const prefix =
    basename(globalRoot) === "node_modules" && basename(dirname(globalRoot)) === "lib"
      ? dirname(dirname(globalRoot))
      : dirname(globalRoot);
  return join(prefix, "bin", "runnel");
}

async function stopRunningServer(directory: string): Promise<boolean> {
  const status = await daemonCommand(directory, "status");
  if (!status.ok) throw new Error("status failed");
  if (!("running" in status.data) || !status.data.running) return false;
  if (!(await daemonCommand(directory, "stop")).ok) throw new Error("stop failed");
  return true;
}

export interface UpdateOptions {
  directory: string;
  channel?: UpdateChannel | undefined;
  check?: boolean | undefined;
  json?: boolean | undefined;
  /** The rest replace the running process's own values in tests. */
  installedVersion?: string;
  packageRoot?: string;
  env?: NodeJS.ProcessEnv;
  stdout?: Pick<NodeJS.WriteStream, "write">;
  stderr?: Pick<NodeJS.WriteStream, "write">;
  stopServer?: (directory: string) => Promise<boolean>;
  relaunchServer?: (directory: string) => Promise<boolean>;
}

/**
 * Update a global npm install to the newest release of its channel: stop the background server,
 * install the exact version, check that the new binary reports it, then refresh an installed agent
 * skill with the new binary. Text output goes to stdout; with `json` it goes to stderr so stdout
 * carries only the result object.
 */
export async function runUpdate(
  options: UpdateOptions
): Promise<{ result: UpdateResult; exitCode: number }> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const env = options.env ?? process.env;
  const platform = process.platform;
  const from = options.installedVersion ?? cliVersion();
  const channel = options.channel ?? (from.includes("-dev.") ? "dev" : "stable");
  const say = (message: string) => (options.json ? stderr : stdout).write(`${message}\n`);
  const finish = (partial: Partial<UpdateResult> & { ok: boolean }, exitCode = 0) => ({
    result: { channel, from, to: null, updated: false, skillRefreshed: false, ...partial },
    exitCode,
  });
  const capture = (invocation: Invocation, timeoutMs: number) =>
    run(invocation, { env, timeoutMs });

  const rootLookup = await capture(
    npmInvocation("npm", ["root", "-g"], platform, env),
    npmQueryTimeoutMs
  );
  const globalRoot = rootLookup.code === 0 ? rootLookup.stdout.trim() : "";
  const installMethod =
    globalRoot !== "" &&
    (await canonical(options.packageRoot ?? fileURLToPath(new URL("..", import.meta.url)))) ===
      (await canonical(join(globalRoot, packageName)))
      ? ("npm-global" as const)
      : ("unsupported" as const);
  const unsupported = `runnel update only works for a global npm install. Run: npm install -g ${packageName}@${distTag(channel)}`;
  if (!options.check && installMethod === "unsupported") {
    stderr.write(`${unsupported}\n`);
    return finish({ ok: false, code: "unsupported-install" }, 1);
  }

  const lookup = await capture(
    npmInvocation("npm", ["view", `${packageName}@${distTag(channel)}`, "version"], platform, env),
    npmQueryTimeoutMs
  );
  const target = lookup.stdout.trim();
  // The version is interpolated into an npm command below, so it must be strict semver.
  if (lookup.code !== 0 || !versionPattern.test(target)) {
    stderr.write(
      `Cannot look up the ${channel} release of ${packageName} with npm. Check your network and npm registry configuration, then retry.\n`
    );
    return finish({ ok: false, code: "update-check-failed" }, 1);
  }

  const order = compareVersions(target, from);
  const refusal = isPlaceholderVersion(target)
    ? {
        code: "no-stable-release",
        message: `Refusing to update: ${target} is a placeholder build, not a release.`,
      }
    : order < 0 && options.channel === undefined
      ? {
          code: "downgrade",
          message: `Refusing to downgrade runnel from ${from} to ${target}. Pass --channel to request that channel's release explicitly.`,
        }
      : undefined;

  if (options.check) {
    const available = refusal === undefined && order !== 0;
    const note =
      refusal?.message ??
      (available && installMethod === "unsupported"
        ? `An update would be refused: ${unsupported}`
        : undefined);
    if (!options.json)
      stdout.write(
        refusal === undefined && order === 0
          ? `runnel ${from} is the latest ${channel} release.\n`
          : `Installed: ${from}\nAvailable: ${target} (${channel} channel)\n${available ? `Update available: run \`runnel update\` to install ${target}.\n` : ""}Install method: ${installMethod}\n${note === undefined ? "An update would proceed.\n" : `Note: ${note}\n`}`
      );
    return finish({
      ok: true,
      to: target,
      updateAvailable: available,
      installMethod,
      ...(note === undefined ? {} : { note }),
    });
  }
  if (refusal !== undefined) {
    stderr.write(`${refusal.message}\n`);
    return finish({ ok: false, to: target, code: refusal.code }, 1);
  }
  if (order === 0) {
    if (!options.json) stdout.write(`runnel ${from} is the latest ${channel} release.\n`);
    return finish({ ok: true, to: target });
  }

  const jsEntry = join(globalRoot, packageName, "dist", "cli.js");
  const shim = shimPath(globalRoot, platform);
  // Windows verifies through Node and the JS entry: running the `.cmd` shim would need a shell.
  const installed = (args: string[]): Invocation =>
    platform !== "win32" && existsSync(shim)
      ? { command: shim, args, shell: false }
      : { command: process.execPath, args: [jsEntry, ...args], shell: false };
  const output = (invocation: Invocation, timeoutMs: number, runEnv = env): Promise<RunResult> =>
    run(invocation, { env: runEnv, timeoutMs, inherit: !options.json });

  let wasRunning: boolean;
  try {
    wasRunning = await (options.stopServer ?? stopRunningServer)(options.directory);
  } catch {
    stderr.write(
      "Cannot stop the Runnel server (it may already be running in the foreground). Stop it with Ctrl+C there, then run update again. No files were changed.\n"
    );
    return finish({ ok: false, to: target, code: "stop-failed" }, 1);
  }
  if (wasRunning) say("Stopping the Runnel server before updating.");

  // Never leave the server silently stopped, and always say how to roll back: the files on disk
  // may already belong to the new version.
  const recover = async (headline: string, code: "install-failed" | "verify-failed") => {
    let relaunched = false;
    if (
      wasRunning &&
      (
        await capture(
          { command: process.execPath, args: [jsEntry, "--version"], shell: false },
          verifyTimeoutMs
        )
      ).code === 0
    )
      relaunched = await (options.relaunchServer ?? ensureDaemon)(options.directory).catch(
        () => false
      );
    stderr.write(
      `${headline} Recovery: the installed files may already be the new version. To roll back, run \`npm install -g ${packageName}@${from}\`; to retry the update instead, fix the cause and run \`runnel update\` again.${relaunched ? " The background server was restarted." : ""}\n`
    );
    return finish({ ok: false, to: target, code }, 1);
  };

  const spec = `${packageName}@${target}`;
  say(`Updating runnel ${from} → ${target} (${channel} channel)…`);
  const install = await output(
    npmInvocation("npm", ["install", "-g", spec], platform, env),
    npmInstallTimeoutMs
  );
  if (install.code !== 0) {
    if (install.stderr.trim() !== "") stderr.write(install.stderr);
    return recover(`Failed to install ${spec}. Runnel was not updated.`, "install-failed");
  }

  const verified = await capture(installed(["--version"]), verifyTimeoutMs);
  if (verified.code !== 0 || verified.stdout.trim() !== target)
    return recover(
      `Installed ${spec} but the new \`runnel\` binary did not report ${target}. Run \`runnel --version\` to check the install.`,
      "verify-failed"
    );

  let skillRefreshed = false;
  if ((await readSkillPreference(options.directory))?.choice === "installed") {
    const refresh = await output(installed(["skill", "install"]), skillsCliTimeoutMs, {
      ...env,
      [nonInteractiveSkillEnv]: "1",
    });
    skillRefreshed = refresh.code === 0;
    if (!skillRefreshed)
      stderr.write(
        "Warning: the agent skill could not be refreshed for the new version. Run `runnel skill install` to retry.\n"
      );
  }
  say(`Updated runnel ${from} → ${target} (${channel} channel).`);
  return finish({ ok: true, to: target, updated: true, skillRefreshed });
}

/** `runnel update`: prints the JSON result when asked and returns the exit code. */
export async function updateCommand(options: {
  channel?: UpdateChannel | undefined;
  check?: boolean | undefined;
  json?: boolean | undefined;
}): Promise<number> {
  let directory: string;
  try {
    directory = catalogDirectory();
  } catch {
    if (options.json) {
      const from = cliVersion();
      const channel = options.channel ?? (from.includes("-dev.") ? "dev" : "stable");
      process.stdout.write(
        `${JSON.stringify({ ok: false, channel, from, to: null, updated: false, skillRefreshed: false, code: "CatalogInvalid" })}\n`
      );
    } else process.stderr.write(`${invalidPathMessage}\n`);
    return 1;
  }
  const { result, exitCode } = await runUpdate({ ...options, directory });
  if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
  return exitCode;
}
