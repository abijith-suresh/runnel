import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { install } from "./package-install.mjs";

const {
  values: { tarball },
} = parseArgs({ options: { tarball: { type: "string" } } });
if (tarball !== undefined) assert(isAbsolute(tarball));
using temp = mkdtempDisposableSync(join(tmpdir(), "runnel-pack-"));
const { pack, prefix, pkg } = install(temp.path, tarball);
const files = pack.files.map(({ path }) => path);
const required = [
  "LICENSE",
  "README.md",
  "package.json",
  "skills/runnel/SKILL.md",
  "skills/runnel/references/cli.md",
  "dist/THIRD-PARTY-LICENSES.txt",
  "dist/cli.js",
  "dist/server.js",
  "dist/script.js",
  "dist/ui/index.html",
  "dist/ui/third-party-notices.txt",
];
for (const file of required) assert(files.includes(file), `Missing ${file}`);
const assets = files.filter((file) => file.startsWith("dist/ui/assets/"));
for (const extension of [".woff2", ".css", ".js"])
  assert(
    assets.some((file) => file.endsWith(extension)),
    `Missing UI ${extension}`
  );
let gzipBytes = 0;
for (const file of files) {
  assert(
    required.includes(file) ||
      /^dist\/[\w-]+-[\w-]{8}\.js$/.test(file) ||
      /^dist\/ui\/assets\/[\w-]+\.(js|css|woff2)$/.test(file),
    `Unexpected ${file}`
  );
  if (!file.endsWith(".js")) continue;
  const js = readFileSync(join(pkg, file), "utf8");
  assert.doesNotMatch(js, /["'`]@runnel\//);
  if (assets.includes(file)) gzipBytes += gzipSync(js).length;
}
assert(gzipBytes <= 110000, `UI JavaScript: ${gzipBytes} bytes gzipped`);

const require = createRequire(join(pkg, "package.json"));
const manifest = require("./package.json");
assert.equal(manifest.name, "@abijith-suresh/runnel");
assert(!manifest.private && manifest.publishConfig.access === "public");
assert.equal(manifest.engines.node, ">=24.19.0");
assert.deepEqual(manifest.bin, { runnel: "dist/cli.js" });
assert(readFileSync(join(pkg, manifest.bin.runnel), "utf8").startsWith("#!/usr/bin/env node\n"));
assert.deepEqual(Object.keys(manifest.dependencies), ["@napi-rs/keyring"]);
for (const field of [
  "optionalDependencies",
  "peerDependencies",
  "bundleDependencies",
  "bundledDependencies",
])
  assert.deepEqual(Object.keys(manifest[field] ?? {}), []);
for (const hook of ["preinstall", "install", "postinstall", "prepare"])
  assert(!manifest.scripts[hook]);
// Windows cannot delete a native library that this process has loaded.
execFileSync(
  process.execPath,
  ["-e", 'require("node:assert")(require("@napi-rs/keyring").AsyncEntry)'],
  { cwd: pkg }
);

const windows = process.platform === "win32";
const launcher = join(prefix, windows ? "runnel.cmd" : "bin/runnel");
const env = { ...process.env, RUNNEL_HOME: join(temp.path, "home"), RUNNEL_LAUNCHER: launcher };
function run(...args) {
  const options = { cwd: temp.path, env, encoding: "utf8", timeout: 15000 };
  return (
    windows
      ? execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `& $env:RUNNEL_LAUNCHER ${args.join(" ")}; exit $LASTEXITCODE`,
          ],
          options
        )
      : execFileSync(launcher, args, options)
  ).trim();
}
assert.equal(run("--version"), manifest.version);
assert.match(run("help"), /runnel find/);
assert.match(run("guide", "all"), /^# Runnel/);
try {
  assert.deepEqual(JSON.parse(run("connection", "list")), { ok: true, data: { environments: [] } });
} finally {
  run("server", "stop");
}
const tests = ["cli", "lifecycle", "http", "scripts", "postgres"].map(
  (name) => `apps/cli/test/${name}.test.mts`
);
execFileSync(process.execPath, ["--test", "--test-concurrency=4", ...tests], {
  env: { ...env, RUNNEL_TEST_PACKAGE: pkg },
  stdio: "inherit",
});
