/** What every check against a real database needs from Podman. */
import { execFile, execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
export const podman = async (...args) => (await run("podman", args)).stdout.trim();

/**
 * Downloads an image that isn't here yet. A registry can refuse or stall, so this tries three
 * times. Nothing else in a check is ever tried again.
 */
export async function pull(image) {
  try {
    await podman("image", "exists", image);
    return;
  } catch {}
  for (let attempt = 1; ; attempt++) {
    try {
      // Told to stop with SIGTERM, Podman 4 gives up and exits 0, as if it had the image.
      const limit = { timeout: 240_000, killSignal: "SIGKILL" };
      await run("podman", ["pull", "--quiet", image], limit);
      return;
    } catch (error) {
      const reason = error.killed ? "timed out" : error.stderr || error.message;
      console.error(`Attempt ${attempt} of 3 to pull ${image}: ${reason}`);
      if (attempt === 3) throw new Error(`Could not pull ${image}.`, { cause: error });
      await delay(5000);
    }
  }
}

/**
 * Runs `podman` once more as this process ends, also when someone stops it halfway. Call it before
 * creating what it removes, and create that synchronously, so that no signal can come in between.
 */
export function atExit(...args) {
  process.once("exit", () => execFileSync("podman", args, { stdio: "ignore" }));
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
}
