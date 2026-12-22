import { RunnelError } from "../protocol.ts";
import { call, system32 } from "./connect.ts";

const windows = process.platform === "win32";

/**
 * The link lets its holder in, so it is only shown to someone who asks for it in a terminal. An
 * agent can have a terminal too, which is why a browser that won't open never shows it.
 */
export async function openUi(print = false) {
  if (print && !process.stdout.isTTY)
    throw new RunnelError(
      "TerminalRequired",
      "The link is private, so it is only printed in a terminal. Ask the person to run runnel ui in their own terminal."
    );
  const reply = await call("ui", {});
  if (!reply.ok) return reply;
  const { url } = reply.data;
  if (!print) {
    if (await openBrowser(url)) return "Opened Runnel in your browser.";
    throw new RunnelError(
      "TerminalRequired",
      "No browser could be opened from here. A person can run runnel ui --print in their own terminal to get a private link. An agent should ask them to, not run it."
    );
  }
  return `Open this private link within 5 minutes. It works once.\n${url}`;
}

async function openBrowser(url: string) {
  const rundll = ["url.dll,FileProtocolHandler", url];
  if (windows) return opens(system32("rundll32.exe"), rundll);
  if (process.platform === "darwin") return opens("open", [url]);
  if (await opens("xdg-open", [url])) return true;
  const { WSL_DISTRO_NAME } = process.env;
  return !!WSL_DISTRO_NAME && opens("rundll32.exe", rundll);
}

/** Some openers become the browser and keep running, so staying up counts as success. */
async function opens(command: string, args: string[]) {
  const { spawn } = await import("node:child_process");
  return new Promise<boolean>((resolve) => {
    // Its own process group, so the browser survives whatever ends this command's group.
    const child = spawn(command, args, { stdio: "ignore", windowsHide: true, detached: !windows });
    child.unref();
    const timer = setTimeout(resolve, 1500, true);
    const settle = (opened: boolean) => {
      clearTimeout(timer);
      resolve(opened);
    };
    child.once("error", () => settle(false));
    child.once("exit", (code) => settle(code === 0));
  });
}
