import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

export interface Invocation {
  command: string;
  args: string[];
  shell: boolean;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export const shellUnsafeMessage =
  "Refusing to run through a shell with whitespace or quotes in arguments. Install Node.js/npm in a supported layout and retry.";

/**
 * How to run npm or npx without a shell. POSIX resolves the name through PATH. Windows cannot
 * spawn `.cmd` files without a shell, so it runs npm's own JavaScript entry under this Node when
 * it can find one next to the `.cmd` on PATH (or next to Node), and only otherwise falls back to
 * `<name>.cmd` through a shell.
 */
export function npmInvocation(
  name: "npm" | "npx",
  args: string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath
): Invocation {
  if (platform !== "win32") return { command: name, args, shell: false };
  const script = (directory: string) =>
    join(directory, "node_modules", "npm", "bin", `${name}-cli.js`);
  let entry: string | undefined;
  for (const directory of (env["PATH"] ?? env["Path"] ?? "").split(delimiter)) {
    const trimmed = directory.trim().replace(/^"|"$/g, "");
    if (trimmed !== "" && existsSync(join(trimmed, `${name}.cmd`))) {
      entry = script(trimmed);
      break;
    }
  }
  entry ??= script(dirname(execPath));
  return existsSync(entry)
    ? { command: execPath, args: [entry, ...args], shell: false }
    : { command: `${name}.cmd`, args, shell: true };
}

/**
 * Runs a command, sending SIGTERM after `timeoutMs` and SIGKILL 5s later. A timeout exits 124.
 * Captured output keeps the last 64 KiB of each stream; `inherit` shares the terminal instead.
 * Through a shell, any whitespace or quote in an argument is refused rather than quoted.
 */
export function run(
  invocation: Invocation,
  options: { env?: NodeJS.ProcessEnv | undefined; timeoutMs: number; inherit?: boolean }
): Promise<RunResult> {
  if (
    invocation.shell &&
    (invocation.args.some((arg) => /[\s"]/.test(arg)) || /["\r\n]/.test(invocation.command))
  )
    return Promise.resolve({ code: 1, stdout: "", stderr: shellUnsafeMessage });
  return new Promise((resolve) => {
    const result = { code: 1, stdout: "", stderr: "" };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(invocation.command, invocation.args, {
        env: options.env ?? process.env,
        shell: invocation.shell,
        windowsHide: true,
        stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve(result);
      return;
    }
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      result.stdout = (result.stdout + chunk).slice(-65536);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      result.stderr = (result.stderr + chunk).slice(-65536);
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, options.timeoutMs);
    timer.unref();
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ ...result, code: timedOut ? 124 : (code ?? 1) });
    };
    child.once("error", () => done(1));
    child.once("close", done);
  });
}
