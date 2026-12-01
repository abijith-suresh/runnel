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
      data: { env: "work", connection: "primary", provider: "mongodb", defaultDatabase: "app" },
    });
    assert.equal((await run(["add", "work"], { status: 1 })).error.code, "ConnectionNameConflict");
    const adminNote = "admin treated as the authentication database; no default database set";
    assert.deepEqual(
      (
        await run(["add", "fresh", "-c", "reporting"], {
          answer: "mongodb://fixture:admin-private-value@synthetic.invalid/admin",
        })
      ).data,
      { env: "fresh", connection: "reporting", provider: "mongodb", note: adminNote }
    );
    assert.equal((await run(["ls"])).data.environments[0].defaultConnection, "reporting");
    await run(["add", "fresh"], { answer: primary });
    assert.equal((await run(["ls"])).data.environments[0].defaultConnection, "reporting");
    await run(["add", "fresh", "-c", "third"], { answer: alternate });
    await run(["connection", "remove", "reporting", "-e", "fresh"]);
    assert.equal((await run(["ls"])).data.environments[0].defaultConnection, undefined);
    assert.equal(
      (await run(["connection", "default-db", "chosen", "-e", "fresh"], { status: 1 })).error.code,
      "ConnectionRequired"
    );
    await run(["connection", "default-db", "chosen", "-e", "fresh", "-c", "third"]);
    await run(["connection", "default", "primary", "-e", "fresh"]);
    await run(["connection", "remove", "primary", "-e", "fresh"]);
    const remaining = (await run(["ls"])).data.environments[0];
    assert.equal(remaining.defaultConnection, "third");
    assert.equal(remaining.connections[0].defaultDatabase, "chosen");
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
      defaultConnection: "primary",
      connections: [
        {
          name: "primary",
          provider: "mongodb",
          defaultDatabase: "app",
          knownDatabases: known[0],
          refreshedAt: refreshed ? MatchDate : null,
        },
        {
          name: "warehouse",
          provider: "fake",
          defaultDatabase: "warehouse",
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
    await run(["connection", "default-db", "chosen", "-e", "work"]);
    assert.equal((await run(["list", "-e", "work"])).data.collections[0].name, "chosen");
    assert.equal(
      (await run(["list", "-e", "work", "-c", "primary", "-d", "uncached"])).data.db,
      "uncached"
    );
    const queryFailure = await run(["list", "-e", "work", "-d", "denied"], { status: 1 });
    assert.equal(queryFailure.error.code, "PermissionDenied");
    const history = await run(["history"]);
    assert.equal(history.data.entries.length, 3);
    assert.equal(history.data.entries[0].outcome.code, "PermissionDenied");
    assert.doesNotMatch(
      await readFile(join(home, "history", "entries.json"), "utf8"),
      secretPattern
    );
    await run(["connection", "remove", "warehouse", "-e", "work"]);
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
