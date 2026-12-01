import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startDaemon } from "../dist/daemon-server.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const terminal = new URL("./fixtures/catalog-terminal.mjs", import.meta.url);
const worker = new URL("./fixtures/catalog-worker.mjs", import.meta.url);
const primary = "mongodb://fixture:primary-private-value@synthetic.invalid/app?authSource=admin";
const alternate = "mongodb+srv://fixture:alternate-private-value@synthetic.invalid/warehouse";
const denied = "mongodb://fixture:denied-private-value@synthetic.invalid/";
const malformed = "mysql://fixture:invalid-private-value@synthetic.invalid/";

test("CLI registers offline, refreshes MongoDB and a fake provider through IPC, and cleans up credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "runnel-catalog-cli-"));
  const home = join(root, "catalog");
  const vault = join(root, "vault");
  const path = join(home, "catalog.json");
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  const secretPattern = /(?:mongodb(?:\+srv)?|mysql):\/\/|private-value|secretRef|keyring:runnel\//;
  const run = async (args: string[], options: { status?: number; answer?: string } = {}) => {
    const { status = 0, answer } = options;
    const output = await new Promise<{ exit: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, ["--import", terminal.href, cli, ...args], {
          env: { ...process.env, RUNNEL_HOME: home },
          stdio: ["pipe", "pipe", "pipe"],
          timeout: 15000,
        });
        let stdout = "";
        let stderr = "";
        let answered = false;
        child.stdout.setEncoding("utf8").on("data", (bytes: string) => {
          stdout += bytes;
        });
        child.stderr.setEncoding("utf8").on("data", (bytes: string) => {
          stderr += bytes;
          if (
            answer !== undefined &&
            !answered &&
            stderr.includes("Connection string (hidden): ")
          ) {
            answered = true;
            child.stdin.end(`${answer}\r`);
          }
        });
        if (answer === undefined) child.stdin.end();
        child.once("error", reject);
        child.once("close", (exit) => resolve({ exit, stdout, stderr }));
      }
    );
    assert.equal(output.exit, status, output.stdout + output.stderr);
    assert.equal(output.stderr.trim(), answer === undefined ? "" : "Connection string (hidden):");
    assert.doesNotMatch(output.stdout + output.stderr, secretPattern);
    assert.equal(output.stdout.trim().split("\n").length, 1);
    return JSON.parse(output.stdout);
  };

  try {
    assert.deepEqual(await run(["ls"]), { ok: true, data: { environments: [] } });
    assert(!existsSync(home));
    assert.equal(
      (await run(["add", "bad"], { answer: malformed, status: 1 })).error.code,
      "ConnectionInvalid"
    );
    assert(!existsSync(vault));
    assert.deepEqual(await run(["add", "work"], { answer: primary }), {
      ok: true,
      data: { env: "work", connection: "primary", provider: "mongodb" },
    });
    assert.equal((await run(["add", "work"], { status: 1 })).error.code, "ConnectionNameConflict");
    const unrefreshed = await run(["list"], { status: 1 });
    assert.equal(unrefreshed.error.code, "DatabaseRequired");
    assert.match(unrefreshed.error.message, /runnel ls --refresh/);
    assert(!existsSync(join(home, "daemon")));
    assert.deepEqual(
      (
        await run(["add", "fresh", "-c", "reporting"], {
          answer: "mongodb://fixture:admin-private-value@synthetic.invalid/admin",
        })
      ).data,
      { env: "fresh", connection: "reporting", provider: "mongodb" }
    );
    await run(["add", "fresh"], { answer: primary });
    const environments = await run(["list", "-d", "app"], { status: 1 });
    assert.equal(environments.error.code, "EnvironmentRequired");
    assert.match(environments.error.message, /fresh, work/);
    const connections = await run(["list", "-e", "fresh", "-d", "app"], { status: 1 });
    assert.equal(connections.error.code, "ConnectionRequired");
    assert.match(connections.error.message, /primary, reporting/);
    const unknown = await run(["list", "-e", "fresh", "-c", "reporting"], { status: 1 });
    assert.equal(unknown.error.code, "DatabaseRequired");
    assert.match(unknown.error.message, /runnel ls --refresh/);
    await run(["environment", "remove", "fresh"]);
    await run(["add", "work", "-c", "warehouse"], { answer: alternate });
    await run(["add", "blocked"], { answer: denied });
    assert(!existsSync(join(home, "daemon")));
    assert(!existsSync(join(home, "history", "entries.json")));
    const contents = await readFile(path, "utf8");
    assert.doesNotMatch(contents, /private-value|mongodb:|mysql:|aliases/);
    const catalog = JSON.parse(contents);
    assert.equal(catalog.schemaVersion, 3);
    const credential = (reference: string) =>
      readFile(join(vault, reference.split("/")[1]!), "utf8");
    assert.equal(
      await credential(catalog.environments.work.connections.primary.secretRef),
      primary
    );
    assert.equal(
      await credential(catalog.environments.work.connections.warehouse.secretRef),
      alternate
    );
    assert.equal(
      await credential(catalog.environments.blocked.connections.primary.secretRef),
      denied
    );
    // The test fixture supplies a second provider without adding it to production wiring.
    catalog.environments.work.connections.warehouse.provider = "fake";
    await writeFile(path, JSON.stringify(catalog));
    const cached = (known: [string[], string[]], refreshed: boolean) => ({
      name: "work",
      connections: [
        {
          name: "primary",
          provider: "mongodb",
          knownDatabases: known[0],
          refreshedAt: refreshed ? MatchDate : null,
        },
        {
          name: "warehouse",
          provider: "fake",
          knownDatabases: known[1],
          refreshedAt: refreshed ? MatchDate : null,
        },
      ],
    });
    const MatchDate = /^\d{4}-\d{2}-\d{2}T.*Z$/;
    const checkRefreshed = (env: { connections: { refreshedAt: string }[] }) => {
      const actual = {
        ...env,
        connections: env.connections.map((connection) => {
          assert.match(connection.refreshedAt, MatchDate);
          return { ...connection, refreshedAt: MatchDate };
        }),
      };
      assert.deepEqual(actual, cached([["app", "reporting"], []], true));
    };
    const offline = await run(["ls"]);
    assert.deepEqual(offline.data.environments[1], cached([[], []], false));
    assert(!existsSync(join(home, "daemon")));

    daemon = await startDaemon(home, { workerEntrypoint: worker });
    const partial = await run(["ls", "--refresh"], { status: 1 });
    assert.equal(partial.ok, false);
    assert.equal(partial.error, undefined);
    assert.equal(partial.data.environments.length, 2);
    const [blocked, work] = partial.data.environments;
    assert.deepEqual(blocked, {
      ...offline.data.environments[0],
      connections: [
        {
          ...offline.data.environments[0].connections[0],
          refreshError: { code: "PermissionDenied" },
        },
      ],
    });
    checkRefreshed(work);
    assert.deepEqual((await run(["ls"])).data.environments, [offline.data.environments[0], work]);
    await run(["environment", "remove", "blocked"]);
    const refreshed = await run(["ls", "--refresh"]);
    assert.equal(refreshed.ok, true);
    checkRefreshed(refreshed.data.environments[0]);
    const beforeTest = JSON.parse(await readFile(path, "utf8"));
    beforeTest.environments.work.connections.primary.knownDatabases = [];
    beforeTest.environments.work.connections.primary.refreshedAt = null;
    await writeFile(path, JSON.stringify(beforeTest));
    await run(["connection", "test", "primary", "-e", "work"]);
    checkRefreshed((await run(["ls"])).data.environments[0]);
    const databases = await run(["list", "-c", "primary"], { status: 1 });
    assert.equal(databases.error.code, "DatabaseRequired");
    assert.match(databases.error.message, /"app", "reporting"/);
    const exportPath = join(root, "selection.json");
    for (const operation of [
      ["describe", "users"],
      ["find", "users"],
      ["count", "users"],
      ["aggregate", "users", "--pipeline", "[]"],
      ["export", "users", "--output", exportPath],
      ["run", join(root, "selection.mjs")],
    ]) {
      const failure = await run([...operation, "-c", "primary"], { status: 1 });
      assert.equal(failure.error.code, "DatabaseRequired");
      assert.match(failure.error.message, /"app", "reporting"/);
    }
    assert(!existsSync(exportPath));
    const empty = await run(["list", "-c", "warehouse"], { status: 1 });
    assert.equal(empty.error.code, "DatabaseRequired");
    assert.match(empty.error.message, /No databases are cached/);
    assert.equal((await run(["list", "-c", "primary", "-d", "uncached"])).data.db, "uncached");
    await run(["connection", "remove", "warehouse", "-e", "work"]);
    assert.equal((await run(["list", "-d", "app"])).data.collections[0].name, "app");
    const cache = JSON.parse(await readFile(path, "utf8"));
    cache.environments.work.connections.primary.knownDatabases = [
      "admin",
      "app",
      "config",
      "local",
    ];
    await writeFile(path, JSON.stringify(cache));
    assert.equal((await run(["list"])).data.db, "app");
    const queryFailure = await run(["list", "-e", "work", "-d", "denied"], { status: 1 });
    assert.equal(queryFailure.error.code, "PermissionDenied");
    const history = await run(["history"]);
    assert.equal(
      history.data.entries.filter((entry: { operation: string }) => entry.operation === "list")
        .length,
      4
    );
    assert(
      history.data.entries.some(
        (entry: { targets: { env?: string; connection?: string } }) =>
          entry.targets.env === "work" && entry.targets.connection === "primary"
      )
    );
    assert.equal(history.data.entries[0].outcome.code, "PermissionDenied");
    assert.doesNotMatch(
      await readFile(join(home, "history", "entries.json"), "utf8"),
      secretPattern
    );
    assert.equal((await readdir(vault)).length, 1);
    await run(["add", "work", "-c", "another"], { answer: alternate });
    assert.equal((await readdir(vault)).length, 2);
    await run(["environment", "remove", "work"]);
    assert.deepEqual(await readdir(vault), []);
    assert.deepEqual(await run(["ls"]), { ok: true, data: { environments: [] } });
  } finally {
    await daemon?.stop();
    await rm(root, { recursive: true, force: true });
  }
});
