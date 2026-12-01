import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { parseNpmPackOutput, runNpm } from "./npm-command.mjs";

export const packageName = "@abijith-suresh/runnel";
export const packageDirectory = "apps/cli";
export const readManifest = (root) =>
  JSON.parse(readFileSync(resolve(root, packageDirectory, "package.json"), "utf8"));

/** npm's Windows .cmd shim uses an unquoted SET dp0=%~dp0. */
export function installationPath(destination, platform = process.platform) {
  const path = platform === "win32" ? win32 : posix;
  if (typeof destination !== "string" || !path.isAbsolute(destination))
    throw new Error("Supply an absolute path to a new installation directory.");
  const directory = path.resolve(destination);
  if (
    platform === "win32" &&
    (/[&%^!]/.test(directory) || [...directory].some((character) => character.charCodeAt(0) < 32))
  )
    throw new Error(
      "Choose a Windows installation path without &, %, ^, ! or control characters. npm's .cmd launcher cannot reliably use them."
    );
  return directory;
}

/** Install the packed CLI into a newly owned directory. */
export function installLocal(root, destination, packedTarball) {
  let directory = installationPath(destination);
  const manifest = readManifest(root);
  try {
    directory = join(realpathSync(dirname(directory)), basename(directory));
  } catch {
    throw new Error(
      "Cannot resolve the installation parent. Its parent must exist and be accessible."
    );
  }
  // Check physical parents too, including junctions and Windows short path aliases.
  directory = installationPath(directory);
  try {
    // Outside the rollback scope: an existing file, directory or link is never ours to remove.
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    throw new Error(
      error.code === "EEXIST"
        ? "The installation destination already exists. Choose a new directory."
        : "Cannot create the installation directory. Its parent must exist and be writable."
    );
  }
  const invoke = (args, cwd) =>
    runNpm(args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    const artifacts = join(directory, "artifacts");
    mkdirSync(artifacts);
    let tarball;
    if (packedTarball) {
      tarball = join(artifacts, basename(packedTarball));
      copyFileSync(packedTarball, tarball);
    } else {
      const packed = parseNpmPackOutput(
        invoke(
          [
            "pack",
            "--workspace",
            packageName,
            "--json",
            "--ignore-scripts",
            "--pack-destination",
            artifacts,
          ],
          root
        )
      );
      assert.deepEqual(
        packed.map(({ name }) => name),
        [packageName]
      );
      const { filename } = packed[0];
      assert(
        typeof filename === "string" && basename(filename) === filename && filename.endsWith(".tgz")
      );
      tarball = join(artifacts, filename);
    }
    writeFileSync(
      join(directory, "package.json"),
      `${JSON.stringify({ private: true, type: "module" })}\n`,
      { mode: 0o600 }
    );
    // Keep the tarball beside the install so its file dependency remains available for npm ci.
    invoke(["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], directory);
    const version = manifest.version;
    assert.equal(
      invoke(["exec", "--offline", "--no", "--", "runnel", "--version"], directory).trim(),
      version
    );
    const binDirectory = join(directory, "node_modules", ".bin");
    const executable = join(binDirectory, process.platform === "win32" ? "runnel.cmd" : "runnel");
    assert(existsSync(executable), "The installed runnel executable is missing.");
    return { directory, binDirectory, executable, version };
  } catch (error) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      throw new Error("Local installation failed and its partial directory could not be removed.");
    }
    throw new Error(
      "Local installation failed. Check the build and npm connectivity. The partial directory was removed.",
      { cause: error }
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3)
      throw new Error("Usage: npm run install:local -- /absolute/new-directory");
    process.stdout.write(`${JSON.stringify(installLocal(process.cwd(), process.argv[2]))}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
