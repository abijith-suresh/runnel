import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { DaemonDescriptor } from "./daemon-protocol.js";

// Keep the detached server's V8 footprint small. The script child uses Node defaults.
export const serverExecArgv = ["--optimize-for-size", "--max-semi-space-size=1", "--jitless"];

const exec = promisify(execFile);
const allowed = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "DBUS_SESSION_BUS_ADDRESS",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "APPDATA",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
  "USERNAME",
  "USERDOMAIN",
  "HOMEDRIVE",
  "HOMEPATH",
  "PATHEXT",
  "COMSPEC",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
]);

export function serverEnvironment(directory: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { RUNNEL_HOME: directory };
  for (const [key, value] of Object.entries(process.env)) {
    if (allowed.has(key.toUpperCase()) || key.startsWith("XDG_")) env[key] = value;
  }
  return env;
}

export const instanceArgument = (instance: string) => `--runnel-server-instance=${instance}`;

/** Only used to reclaim an ownership lock after the endpoint has gone away. */
export async function serverProcessGone(pid: number): Promise<boolean> {
  if (process.platform === "linux") {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    // An unreaped process has no open endpoints and cannot update the lock.
    if (["Z", "X"].includes(stat.charAt(stat.lastIndexOf(")") + 2))) return true;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/** A descriptor PID alone cannot identify a process after PID reuse. */
export async function forceServer(descriptor: DaemonDescriptor): Promise<boolean> {
  const { pid, instance } = descriptor;
  const marker = instanceArgument(instance);
  if (process.platform === "win32") {
    // Hold a process handle until after verifying its command line and issuing termination.
    const script = `
      $ErrorActionPreference = 'Stop'
      $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
      if (!$p) { exit 0 }
      try {
        $null = $p.Handle
        $w = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'
        if ($p.HasExited -or !$w -or $w.CommandLine -notmatch '(?:^|\\s)${marker}(?:\\s|$)') { exit 0 }
        & taskkill.exe /PID ${pid} /T /F | Out-Null
        if ($LASTEXITCODE -ne 0 -and !$p.HasExited) { exit 1 }
        if (!$p.WaitForExit(5000)) { exit 1 }
        'stopped'
      } catch {
        if (!$p.HasExited) { throw }
      }
    `;
    const { stdout } = await exec(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        timeout: 10000,
        windowsHide: true,
      }
    );
    return stdout.trim() === "stopped";
  }
  let command: string;
  let group: string | undefined;
  try {
    const { stdout } = await exec("ps", ["-ww", "-p", String(pid), "-o", "pgid=", "-o", "args="], {
      timeout: 2000,
    });
    command = stdout.trim();
    [group] = command.split(/\s+/, 1);
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
  if (!command.split(/\s+/).includes(marker)) return false;
  try {
    process.kill(group === String(pid) ? -pid : pid, "SIGKILL");
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await serverProcessGone(pid)) return true;
      await delay(20);
    }
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
