import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

// Kept free of Effect and the driver: the CLI loads this on every command.

export const invalidPathMessage = "Runnel configuration paths must be absolute.";

/** The private configuration directory. Throws when an override is not absolute. */
export function catalogDirectory(
  environment: NodeJS.ProcessEnv & {
    RUNNEL_HOME?: string;
    APPDATA?: string;
    XDG_CONFIG_HOME?: string;
  } = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): string {
  const override = environment.RUNNEL_HOME;
  if (override !== undefined) {
    if (!isAbsolute(override)) throw new Error(invalidPathMessage);
    return override;
  }
  const base = platform === "win32" ? environment.APPDATA : environment.XDG_CONFIG_HOME;
  if (base !== undefined && !isAbsolute(base)) throw new Error(invalidPathMessage);
  return join(
    base ?? (platform === "win32" ? join(home, "AppData", "Roaming") : join(home, ".config")),
    "runnel"
  );
}

let version: string | undefined;

/** The installed package version. Throws when the manifest is missing or has no version. */
export function packageVersion(): string {
  if (version === undefined) {
    const manifest: { version?: unknown } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8")
    );
    if (typeof manifest.version !== "string" || !manifest.version)
      throw new Error("Missing package version");
    version = manifest.version;
  }
  return version;
}
