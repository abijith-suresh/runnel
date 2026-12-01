import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_POLL_MS = 1000;
const MISSING_PID_GRACE_MS = 2000;
const STALE_TAKEOVER_GRACE_MS = 5000;

/** Parse boolean-like environment variables such as `CI` and `RUNNEL_NO_TEST_LOCK`. */
export function isTruthyEnv(value) {
  return Boolean(value && value !== "0" && value.toLowerCase() !== "false");
}

/** Return the per-user lock directory path under the OS temp directory. */
export function defaultLockDir(env = process.env) {
  if (env.RUNNEL_CHECK_LOCK_DIR) return resolve(env.RUNNEL_CHECK_LOCK_DIR);
  const user =
    typeof process.getuid === "function"
      ? String(process.getuid())
      : (env.USERNAME || env.USER || userInfo().username || "user").replace(
          /[^a-zA-Z0-9._-]/g,
          "_"
        );
  return join(tmpdir(), `runnel-check-lock-${user}`);
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readLockPid(pidFile) {
  try {
    const raw = readFileSync(pidFile, "utf8").trim();
    if (!/^\d+$/.test(raw)) return undefined;
    const pid = Number(raw);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

function directoryAgeMs(path) {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

function tryTakeOverStaleLock(lockDir, pidFile, missingPidGraceMs) {
  const takeoverDir = `${lockDir}.takeover`;
  try {
    mkdirSync(takeoverDir);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const age = directoryAgeMs(takeoverDir);
    if (age !== undefined && age >= STALE_TAKEOVER_GRACE_MS) {
      rmSync(takeoverDir, { recursive: true, force: true });
    }
    return false;
  }
  try {
    const pid = readLockPid(pidFile);
    if (pid !== undefined && isProcessAlive(pid)) return false;
    if (pid === undefined) {
      const age = directoryAgeMs(lockDir);
      if (age === undefined || age < missingPidGraceMs) return false;
    }
    rmSync(lockDir, { recursive: true, force: true });
    return true;
  } finally {
    rmSync(takeoverDir, { recursive: true, force: true });
  }
}

function delay(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolvePromise(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Acquire the per-user lock directory, polling until available or taking over stale locks. */
export async function acquireLock({
  lockDir = defaultLockDir(),
  pollIntervalMs = DEFAULT_POLL_MS,
  missingPidGraceMs = MISSING_PID_GRACE_MS,
  stderr = process.stderr,
  abortSignal,
} = {}) {
  const pidFile = join(lockDir, "pid");
  let announced = false;
  while (!abortSignal?.aborted) {
    try {
      mkdirSync(lockDir);
      try {
        writeFileSync(pidFile, `${process.pid}\n`, "utf8");
      } catch (error) {
        rmSync(lockDir, { recursive: true, force: true });
        throw error;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          const current = readLockPid(pidFile);
          if (current === undefined || current === process.pid) {
            rmSync(lockDir, { recursive: true, force: true });
          }
        } catch {}
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }

    const holderPid = readLockPid(pidFile);
    if (holderPid !== undefined) {
      if (!isProcessAlive(holderPid)) {
        if (tryTakeOverStaleLock(lockDir, pidFile, missingPidGraceMs)) continue;
      }
    } else {
      const age = directoryAgeMs(lockDir);
      if (age === undefined) continue;
      if (age >= missingPidGraceMs) {
        if (tryTakeOverStaleLock(lockDir, pidFile, missingPidGraceMs)) continue;
      } else if (age < 200) {
        if (!(await delay(Math.min(pollIntervalMs, 50), abortSignal))) break;
        continue;
      }
    }

    if (!announced) {
      announced = true;
      const owner = holderPid !== undefined ? ` held by pid ${holderPid}` : "";
      stderr.write(`Waiting for local check lock${owner} (${lockDir})...\n`);
    }
    if (!(await delay(pollIntervalMs, abortSignal))) break;
  }
  const error = new Error("Aborted while waiting for local check lock");
  error.name = "AbortError";
  throw error;
}

function resolveSpawnSpec(command, args, env) {
  if (command === "node") {
    return { executable: process.execPath, spawnArgs: args, shell: false };
  }
  if (command === "npm") {
    const entry = env.npm_execpath;
    if (entry && isAbsolute(entry) && /\.(?:c?js|mjs)$/i.test(entry)) {
      return { executable: process.execPath, spawnArgs: [entry, ...args], shell: false };
    }
    if (process.platform === "win32") {
      return { executable: "npm.cmd", spawnArgs: args, shell: true };
    }
  }
  return { executable: command, spawnArgs: args, shell: false };
}

function signalExitCode(signal) {
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

export function runChild(command, args, env = process.env, stderr = process.stderr) {
  const { executable, spawnArgs, shell } = resolveSpawnSpec(command, args, env);
  return new Promise((resolvePromise) => {
    let interruptedSignal;
    let settled = false;
    const child = spawn(executable, spawnArgs, { stdio: "inherit", env, shell });
    const forward = (signal) => {
      if (!interruptedSignal) interruptedSignal = signal;
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(signal);
        } catch {}
      }
    };
    const cleanupListeners = () => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };
    const onSigint = () => forward("SIGINT");
    const onSigterm = () => forward("SIGTERM");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      stderr.write(`${error.message}\n`);
      resolvePromise(1);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (code !== null) resolvePromise(code);
      else resolvePromise(signalExitCode(signal ?? interruptedSignal));
    });
  });
}

/** Replace the current process on POSIX when safe, or spawn a child with inherited stdio. */
export function execOrRun(command, args, env = process.env, stderr = process.stderr) {
  const { executable, spawnArgs, shell } = resolveSpawnSpec(command, args, env);
  if (
    !shell &&
    isAbsolute(executable) &&
    existsSync(executable) &&
    process.platform !== "win32" &&
    typeof process.execve === "function"
  ) {
    process.execve(executable, [executable, ...spawnArgs], env);
  }
  return runChild(command, args, env, stderr);
}

/** Run `command` with `args` under the per-user lock unless bypassed by env vars. */
export async function runWithLock(
  command,
  args,
  {
    env = process.env,
    lockDir = defaultLockDir(env),
    pollIntervalMs = DEFAULT_POLL_MS,
    missingPidGraceMs = MISSING_PID_GRACE_MS,
    stderr = process.stderr,
    allowExecve = false,
  } = {}
) {
  const skip =
    isTruthyEnv(env.CI) ||
    isTruthyEnv(env.RUNNEL_NO_TEST_LOCK) ||
    isTruthyEnv(env.RUNNEL_CHECK_LOCK_HELD);
  if (skip) {
    return allowExecve
      ? execOrRun(command, args, env, stderr)
      : runChild(command, args, env, stderr);
  }

  const controller = new AbortController();
  let waitSignal;
  const onWaitSignal = (signal) => {
    waitSignal = signal;
    controller.abort();
  };
  const onSigint = () => onWaitSignal("SIGINT");
  const onSigterm = () => onWaitSignal("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  let release;
  try {
    release = await acquireLock({
      lockDir,
      pollIntervalMs,
      missingPidGraceMs,
      stderr,
      abortSignal: controller.signal,
    });
  } catch (error) {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    if (error?.name === "AbortError" && waitSignal) {
      return signalExitCode(waitSignal);
    }
    throw error;
  }

  process.off("SIGINT", onSigint);
  process.off("SIGTERM", onSigterm);
  process.on("exit", release);
  try {
    return await runChild(command, args, { ...env, RUNNEL_CHECK_LOCK_HELD: "1" }, stderr);
  } finally {
    release();
    process.off("exit", release);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const rawArgs = process.argv.slice(2);
  const commandArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  if (commandArgs.length === 0) {
    process.stderr.write("Usage: node scripts/check-lock.mjs [--] <command> [args...]\n");
    process.exit(2);
  }
  const [command, ...args] = commandArgs;
  const code = await runWithLock(command, args, { allowExecve: true });
  process.exit(code);
}
