import { join } from "node:path";
import { parseNpmPackOutput, runNpm } from "./npm-command.mjs";

export function install(directory, tarball) {
  const name = "@abijith-suresh/runnel";
  const source = tarball
    ? ["--dry-run", tarball]
    : ["--workspace", name, "--pack-destination", directory];
  const [pack] = parseNpmPackOutput(runNpm(["pack", "--json", "--ignore-scripts", ...source]));
  const prefix = join(directory, "global prefix");
  runNpm(
    [
      "install",
      "--global",
      "--prefix",
      prefix,
      "--ignore-scripts",
      tarball ?? join(directory, pack.filename),
    ],
    { cwd: directory }
  );
  const modules = join(prefix, process.platform === "win32" ? "" : "lib", "node_modules");
  return { pack, prefix, pkg: join(modules, name) };
}
