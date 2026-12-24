import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "rolldown";
import { ERRORS } from "../src/protocol.ts";
import { harness, until } from "./harness.mts";
import { mongod } from "./mongod.mts";

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const implementation = JSON.stringify(path("second-provider.mts"));

/** The published build must not contain this second database type. */
const plugin: Plugin = {
  name: "second-provider",
  transform(code, id) {
    if (/[\\/]src[\\/]protocol\.ts$/.test(id))
      return `${code}
PROVIDERS.push({ id: "second", name: "Second SQL", kind: "sql", connectionString: /^(Server=|second:)/, system: ["master"] });`;
    if (/[\\/]providers[\\/]index\.ts$/.test(id))
      return `${code}
providers.second = {
  client: async () => (await import(${implementation})).second,
  script: async () => (await import(${implementation})).startScript,
};`;
  },
};

async function fixture(t: TestContext) {
  const h = harness(t);
  await build({
    input: {
      cli: path("../src/client/cli.ts"),
      server: path("../src/server/main.ts"),
      script: path("../src/providers/script.ts"),
    },
    platform: "node",
    logLevel: "silent",
    external: ["@napi-rs/keyring"],
    transform: { define: { RUNNEL_VERSION: '"0.0.0"', RUNNEL_BUILD: '"second"' } },
    plugins: [plugin],
    output: { dir: join(h.pkg, "dist"), format: "es" },
  });
  const mongo = await mongod(t);
  const { api } = await h.pair();
  const add = (connection: string, uri: string, offline = false) =>
    api("connection add", { env: "a", connection, uri, offline });
  assert((await add("mongo", mongo.uri)).ok);
  const added = await add("sql", "Server=db.internal;Password=do-not-print");
  assert.equal(added.data.provider, "second");
  assert.equal((await api("overview")).data.environments[0].connections[1].host, "db.internal");
  return { ...h, ...mongo, add };
}

test("a provider brings its connection strings, system databases and database names", async (t) => {
  const h = await fixture(t);
  const { databases } = await h.ok("databases", "-c", "sql");
  assert.equal(databases.length, 4);
  for (const db of databases)
    assert.equal((await h.ok("describe", "x", "-c", "sql", "-d", db)).metadata.db, db);
  const choices = await h.error("DatabaseRequired", "describe", "x", "-c", "sql");
  assert.match(choices, /Databases: "Order Items", "a\.b\$c", "é+"\.$/);
  // A pasted connection string must not come back as a name.
  const pasted = " Server=db.internal;Password=do-not-print";
  for (const names of [["x", "-d", pasted], [pasted]])
    assert.equal(
      await h.error("InputInvalid", "describe", ...names, "-c", "sql"),
      ERRORS.InputInvalid
    );
});

test("a command the provider doesn't have names the one to use, before anything else", async (t) => {
  const h = await fixture(t);
  for (const [other, ...command] of [
    ["tables", "collections"],
    ["query", "find", "items"],
    ["query", "count", "items"],
    ["query", "aggregate", "items", "--pipeline", "[]"],
    ["query", "export", "items", "--output", "items.json"],
  ] as const)
    assert.equal(
      await h.error("OperationUnsupported", ...command, "-c", "sql"),
      `Second SQL does not support this command. Use runnel ${other} instead.`
    );
  assert(!existsSync(join(h.dir, "items.json")));
  const [{ timestamp, durationMs, ...latest }] = (await h.ok("history")).entries;
  assert.deepEqual(latest, {
    operation: "find",
    env: "a",
    connection: "sql",
    error: "OperationUnsupported",
  });
  for (const name of ["catalog.json", "history.jsonl"])
    assert(!readFileSync(h.file(name), "utf8").includes("do-not-print"));
});

test("one script reaches both providers, and each ends its own sessions", async (t) => {
  const h = await fixture(t);
  const script = h.file("both.mjs");
  const run = (own: string, body: string) => {
    writeFileSync(script, `export default async ({ db, connect, bson, second }) => { ${body} }`);
    return ["run", script, "-c", own, "-d", own === "sql" ? "a.b$c" : "shop"];
  };
  const mongo = 'await connect({ connection: "mongo" })';
  const sql = 'await connect({ connection: "sql", db: "Order Items" })';
  const insert = 'await other.collection("items").insertOne({ n: 1 });';
  const ended = () => readFileSync(h.file("ended"), "utf8");
  const killed = () => h.commands.flatMap(({ killSessions = [] }) => killSessions);

  assert.deepEqual(
    (
      await h.ok(
        ...run(
          "mongo",
          `const rows = (${sql}).query("one"); const other = db; ${insert}
           return { rows, own: !!bson && !second };`
        )
      )
    ).value,
    { rows: ["Order Items", "one"], own: true }
  );
  assert.equal(ended(), "one\n");
  assert.equal(killed().length, 1);

  assert.deepEqual(
    (
      await h.ok(
        ...run(
          "sql",
          `const other = ${mongo}; ${insert} return { rows: db.query("two"), own: second && !bson };`
        )
      )
    ).value,
    { second: { rows: ["a.b$c", "two"], own: true } }
  );
  assert.equal(ended(), "one\ntwo\n");
  assert.equal(killed().length, 2);
  const inserts = h.commands.filter((command) => "insert" in command);
  assert.deepEqual(
    killed(),
    inserts.map(({ lsid }) => lsid)
  );

  // Neither provider mistakes the other's errors for its own.
  await h.error("PermissionDenied", ...run("mongo", `(${sql}).query("bad")`));
  await h.error("QueryInvalid", ...run("sql", `(${mongo}).client.db("a.b")`));

  const marker = h.file("blocked");
  const { child, done } = h.start(
    run(
      "mongo",
      `(${sql}).query("three");
       (await import("node:fs")).writeFileSync(${JSON.stringify(marker)}, "");
       while (true) {}`
    )
  );
  await until(() => existsSync(marker));
  await h.ok("connection", "remove", "sql", "-e", "a");
  child.kill("SIGTERM");
  await done;
  await until(() => ended().endsWith("three\n"));
});

test("a driver error never brings the connection string to a script", async (t) => {
  const h = await fixture(t);
  const script = h.file("caught.mjs");
  writeFileSync(
    script,
    `import { inspect } from "node:util";
    export default async ({ connect, args }) => {
      const error = await connect({ connection: args[0], db: "master" }).catch((error) => error);
      const own = Reflect.ownKeys(error).map((key) => [String(key), inspect(error[key])]);
      const { code, message, stack, cause } = error;
      return { code, message, all: [own, stack, inspect(cause), inspect(error, { showHidden: true })] };
    };`
  );
  for (const broken of ["open", "handle", "later"]) {
    const uri = `Server=db.internal;Password=do-not-print;Broken=${broken}`;
    assert((await h.add(broken, uri, true)).ok);
    const { value } = await h.ok("run", script, "-c", "mongo", "--", broken);
    assert.equal(value.code, "ConnectionInvalid");
    assert.equal(value.message, ERRORS.ConnectionInvalid);
    assert.doesNotMatch(JSON.stringify(value), /do-not-print|Server=/);
    const own = await h.error("ConnectionInvalid", "run", script, "-c", broken, "-d", "master");
    assert.equal(own, ERRORS.ConnectionInvalid);
  }
});

test("the browser accepts what the table recognizes and only suggests a plain host", async (t) => {
  const { dir } = harness(t);
  const stub: Plugin = {
    name: "stub-api",
    resolveId: (id) => (id === "./api" ? id : null),
    load: (id) => (id === "./api" ? "export const call = 0, environments = 0;" : null),
  };
  const file = join(dir, "model.mjs");
  await build({
    input: path("../ui/model.ts"),
    platform: "node",
    logLevel: "silent",
    plugins: [plugin, stub],
    output: { file, format: "es" },
  });
  const { inspectConnectionString: inspect } = await import(pathToFileURL(file).href);
  for (const [text, suggested] of [
    ["mongodb://user:hunter2@db.example.com:27017/app", "db"],
    ["second://db.internal/app", "db"],
  ])
    assert.deepEqual(inspect(text), { suggested });
  for (const text of [
    "Server=tcp:db.internal,1433;Password=hunter2",
    "Server=db;Password=x://hunter2",
    "second:///home/me/app.db",
    "second:///app?host=/tmp",
    "mongodb://person:hunter2",
    "mongodb://person:hun/ter2@db",
  ])
    assert.deepEqual(inspect(text), {});
  for (const text of ["other://user:hunter2@db", "nothing useful"])
    assert.deepEqual(inspect(text), { error: ERRORS.ConnectionInvalid });
});
