import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const executable = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [executable, ...args], {
    encoding: "utf8",
    env: { ...process.env, RUNNEL_HOME: "invalid-relative-catalog" },
  });

test("no arguments print available options on stdout", () => {
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /runnel \[--help \| --version\]/);
  assert.match(result.stdout, /-h, --help/);
  assert.match(result.stdout, /-v, --version/);
  assert.match(result.stdout, /runnel list \[-e/);
  assert.match(result.stdout, /runnel server status/);
  assert.match(result.stdout, /runnel add/);
  assert.match(result.stdout, /runnel ls/);
  assert.doesNotMatch(
    result.stdout,
    /runnel (?:setup|envs|connections|databases|database)\b|alias/
  );
  assert.match(result.stdout, /runnel find <collection>/);
  assert.match(result.stdout, /Exports save bounded JSON\/EJSON arrays/);
});

test("top-level help includes every export option in its synopsis", () => {
  const result = run(["--help"]);
  assert.equal(result.status, 0, result.stderr);
  const synopsis = result.stdout.match(/^ {2}runnel export .+(?:\n {4}.+)*/m)?.[0];
  assert(synopsis);

  const exportHelp = run(["export", "--help"]);
  assert.equal(exportHelp.status, 0, exportHelp.stderr);
  const options = exportHelp.stdout.split("\nOptions:\n")[1]?.split("\n\n")[0];
  assert(options);
  const flags = (value: string) => new Set(value.match(/--[\w-]+/g));
  assert.deepEqual(flags(synopsis), flags(options));
});

for (const stream of ["stdout", "stderr"] as const) {
  test(`a closed ${stream} pipe exits quietly`, async () => {
    const arg = stream === "stdout" ? "--help" : "unknown-command";
    const child = spawn(process.execPath, [executable, arg], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    });
    child[stream].destroy();
    const openStream = stream === "stdout" ? child.stderr : child.stdout;
    let output = "";
    openStream.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    const [status, signal] = await once(child, "close");
    assert.equal(output, "");
    assert.equal(signal, null);
    assert.equal(status, 0);
  });
}

test("command help works without operands or catalog access and lists only supported options", () => {
  const helpByCommand = new Map<string, string>();
  for (const command of ["find", "count", "run", "export", "server"]) {
    const result = spawnSync(process.execPath, [executable, command, "--help"], {
      encoding: "utf8",
      env: { ...process.env, RUNNEL_HOME: "invalid-relative-catalog" },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, new RegExp(`Usage:\\n  runnel ${command}`));
    helpByCommand.set(command, result.stdout);
  }
  const find = run(["find", "users", "-h"]).stdout;
  for (const option of ["filter", "filter-file", "projection", "sort", "skip", "format"])
    assert(find.includes(`--${option}`));
  assert(!find.includes("--pipeline"));
  assert.equal(helpByCommand.get("count")?.includes("--limit"), false);
  const scripts = helpByCommand.get("run");
  assert(scripts);
  assert.match(scripts, /--args-file/);
  assert.match(scripts, /1500ms/);
  assert.match(scripts, /For 2m30s use 150s/);
  assert(!scripts.includes("--filter"));
  assert.match(helpByCommand.get("export") ?? "", /never replaces/);
  assert.match(run(["server", "status", "-h"]).stdout, /status \| reset \| stop/);
});

test("syntax recovery distinguishes failures, redacts arguments, and never waits for stdin or creates state", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-cli-recovery-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const blocked = join(directory, "blocked");
  writeFileSync(blocked, "private invalid catalog path");
  const cases: [string[], RegExp, string?][] = [
    [["synthetic-secret"], /Unknown command/],
    [["find", "--filter-file", "-"], /Missing collection operand/, "find"],
    [["run", "--args-file", "-"], /Missing script operand/, "run"],
    [["find", "users", "--synthetic-secret=value"], /Unknown option/, "find"],
    [["find", "users", "--limit", "--help"], /Missing value for --limit/, "find"],
    [["find", "--help=synthetic-secret"], /Option --help does not take a value/, "find"],
    [["server"], /Missing server action/, "server"],
    [["environment", "constructor"], /Invalid environment action/, "environment"],
    [["connection", "remove"], /Missing connection name operand/, "connection"],
    [["add", "work", "--uri", "synthetic-secret"], /Unknown option/, "add"],
    [["count", "--limit", "10", "--help"], /Unsupported option --limit/, "count"],
    [
      ["connection", "remove", "primary", "--connection", "primary"],
      /Unsupported option --connection/,
      "connection",
    ],
    [["list", "synthetic-secret", "-e", "local"], /Unexpected operand/, "list"],
  ];
  const home = blocked;
  for (const [args, category, command] of cases) {
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [executable, ...args], {
          env: { ...process.env, RUNNEL_HOME: home },
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 3000,
        });
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.once("error", reject);
        child.once("close", (status) => resolve({ status, stdout, stderr }));
        // Deliberately leave stdin open. Syntax errors must not consume input.
      }
    );
    assert.equal(result.status, 1, JSON.stringify(args));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, category);
    assert(
      result.stderr.includes(
        `Run runnel help${command === undefined ? "" : ` ${command}`} for usage.`
      )
    );
    assert.doesNotMatch(result.stderr, /synthetic-secret|mongodb:|CatalogInvalid/);
    assert.deepEqual(readdirSync(directory), ["blocked"]);
    assert.equal(readFileSync(blocked, "utf8"), "private invalid catalog path");
  }
});

test("help verb prints management action usage without catalog access", () => {
  const result = run(["help", "connection", "remove"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /runnel connection remove <name> -e <environment>/);
  assert.doesNotMatch(result.stdout, /default-db|Set the connection/);
});

test("double dash and JSON option values retain their argument meaning", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "runnel-cli-values-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let index = 0;
  for (const args of [
    ["find", "--env=local", "--", "--help"],
    ["find", "users", "-elocal", "--filter", '{"name":"--help","value":-1}', "--sort", '{"n":-1}'],
  ]) {
    const home = join(directory, `missing-${index++}`);
    const result = spawnSync(process.execPath, [executable, ...args], {
      env: { ...process.env, RUNNEL_HOME: home },
      encoding: "utf8",
      timeout: 15000,
      input: '{"flag":"--help","value":-1}',
    });
    try {
      assert.ifError(result.error);
      assert.equal(
        result.signal,
        null,
        `CLI terminated by ${result.signal}: ${JSON.stringify(args)}`
      );
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stderr, "");
      const output = JSON.parse(result.stdout);
      assert.equal(output.error.code, "EnvironmentNotFound", result.stdout);
      assert(!existsSync(join(home, "catalog.json")));
    } finally {
      // Syntactically valid queries reach the worker and fail on an unconfigured
      // synthetic environment. Stop that worker before removing its private home.
      const stopped = spawnSync(process.execPath, [executable, "server", "stop"], {
        env: { ...process.env, RUNNEL_HOME: home },
        encoding: "utf8",
        timeout: 10000,
      });
      assert.ifError(stopped.error);
      assert.equal(stopped.signal, null, `Daemon stop terminated by ${stopped.signal}`);
      assert.equal(stopped.status, 0, stopped.stderr);
    }
  }
});

test("ui, history, and list enforce configuration path and flag contracts consistently", () => {
  const ui = run(["ui"]);
  assert.equal(ui.status, 1);
  assert.equal(ui.stdout, "");
  assert.equal(ui.stderr, "Runnel configuration paths must be absolute.\n");

  const history = run(["history"]);
  assert.equal(history.status, 1);
  assert.equal(history.stderr, "");
  assert.deepEqual(JSON.parse(history.stdout), {
    ok: false,
    error: {
      code: "CatalogInvalid",
      message: "Runnel configuration paths must be absolute.",
    },
  });

  const listFormat = run(["list", "--format", "json"]);
  assert.equal(listFormat.status, 1);
  assert.equal(listFormat.stdout, "");
  assert.match(listFormat.stderr, /Unsupported option --format/);
});
