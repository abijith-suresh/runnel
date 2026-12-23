import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { install } from "./package-install.mjs";

const { values } = parseArgs({ options: { enforce: { type: "boolean" } } });
// A busy laptop can miss these timings, so only CI fails on them unless asked.
const enforce = values.enforce || process.env.GITHUB_ACTIONS === "true";
using temp = mkdtempDisposableSync(join(tmpdir(), "runnel-measure-"));
const { pack, prefix, pkg } = install(temp.path);
const env = { ...process.env, RUNNEL_HOME: join(temp.path, "home") };
const cli = join(pkg, "dist/cli.js");
const node = (...args) => execFileSync(process.execPath, args, { env, cwd: temp.path });
function median(run, reset) {
  const times = [];
  for (let i = 0; i < 9; i++) {
    reset?.();
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  return Number(times.sort((a, b) => a - b)[4].toFixed(2));
}

const bareMs = median(() => node("-e", ""));
const versionMs = median(() => node(cli, "--version"));
const list = () => node(cli, "connection", "list");
const stop = () => node(cli, "server", "stop");
try {
  const coldMs = median(list, stop);
  const warmMs = median(list);
  const { rssBytes } = JSON.parse(node(cli, "server", "status")).data;
  const installedBytes = readdirSync(prefix, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0);
  console.log(
    JSON.stringify(
      {
        bareMs,
        versionMs,
        warmMs,
        coldMs,
        rssBytes,
        packedBytes: pack.size,
        installedBytes,
      },
      null,
      2
    )
  );
  if (enforce && process.platform === "linux") {
    assert(warmMs - bareMs <= 30, "Warm overhead exceeds 30 ms");
    assert(coldMs <= 500, "Cold start exceeds 500 ms");
    assert(rssBytes <= 90_000_000, "Server RSS exceeds 90 MB");
    console.error("Within the server budgets");
  }
} finally {
  stop();
}
