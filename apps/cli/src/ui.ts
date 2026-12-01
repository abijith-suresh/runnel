import { spawn } from "node:child_process";
import { managerLink } from "./daemon-client.js";

export async function runManager(directory: string, openBrowser = false): Promise<number> {
  const result = await managerLink(directory);
  if (!result.ok || !("url" in result.data) || typeof result.data.url !== "string") {
    process.stderr.write(
      `${result.ok ? "Cannot create a manager login link." : result.error.message}\n`
    );
    return 1;
  }
  const url = result.data.url;
  process.stdout.write(
    `Runnel manager: ${url}\nPair within 60 seconds. Sessions last 15 minutes.\n`
  );
  if (openBrowser) {
    const command =
      process.platform === "win32"
        ? "rundll32.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
    const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
    const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
    child.once("error", () =>
      process.stderr.write("Cannot open the browser. Use the pairing link above.\n")
    );
    child.unref();
  }
  return 0;
}
