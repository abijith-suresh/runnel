import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ERRORS, type RunnelError } from "../src/protocol.ts";
import { readUri } from "../src/providers/postgres/uri.ts";
import { TYPE_STEPS } from "../src/providers/postgres/values.ts";
import { parseExact, parseNumbers, parseResult } from "../src/shared/json.ts";
import { certificate } from "./certificate.mts";
import { harness, until } from "./harness.mts";
import { mongod } from "./mongod.mts";
import { type Answer, postgres } from "./postgres.mts";

const column = (name: string, type: number) => ({ name, type });
const failing = (code: string, message: string, fields = {}): Answer => ({
  error: { code, message, ...fields },
});

async function fixture(t: TestContext, options: Parameters<typeof postgres>[1] = {}) {
  const pg = await postgres(t, options);
  const h = harness(t);
  const { api } = await h.pair();
  const add = (uri: string, connection = "app") =>
    api("connection add", { env: "work", connection, uri });
  return { ...h, pg, api, add };
}

test("names from tables go into describe and query, and every value arrives exact", async (t) => {
  const table = '"Order Stuff"."Items ""x"""';
  const described = {
    table,
    type: "table",
    columns: [{ name: "id", type: "bigint", nullable: false, default: null }],
    primaryKey: ["id"],
    foreignKeys: [],
    indexes: [],
  };
  const h = await fixture(t, {
    tables: [{ name: table, type: "table" }],
    describe: (name) => (name === table ? described : null),
    query: () => ({
      columns: [
        column("big", 20),
        column("amount", 1700),
        column("ratio", 701),
        column("huge", 701),
        column("none", 701),
        column("yes", 16),
        column("doc", 3802),
        column("bigs", 1016),
        column("texts", 1009),
        column("at", 1184),
        column("other", 99999),
        column("null", 3802),
        column("word", 3802),
      ],
      rows: [
        [
          "9007199254740993",
          "1.50",
          "0.1",
          "1e+300",
          "NaN",
          "t",
          '{"n": 12345678901234567890, "p": 1.50, "s": "é"}',
          "{9007199254740993,NULL}",
          '{"a, \\"b\\"",NULL,"NULL"}',
          "2026-01-02 03:04:05.123456+00",
          "(1,2)",
          "null",
          '"null"',
        ],
      ],
    }),
  });
  assert((await h.add(h.pg.uri())).ok);
  const [{ name }] = (await h.ok("tables")).tables;
  assert.deepEqual(await h.ok("describe", name), {
    env: "work",
    connection: "app",
    db: "shop",
    ...described,
  });
  const values = [
    '"9007199254740993","1.50",0.1,1e+300,"NaN",true',
    '{"n":12345678901234567890,"p":1.50,"s":"é"}',
    '["9007199254740993",null],["a, \\"b\\"",null,"NULL"]',
    '"2026-01-02 03:04:05.123456+00","(1,2)",null,"null"',
  ];
  const { stdout } = await h.run("query", `select * from ${name}`);
  assert(stdout.includes(`"rows":[[${values.join(",")}]],"truncated":false`), stdout);
  assert.deepEqual(JSON.parse(stdout).data.columns.at(-4), {
    name: "at",
    type: "timestamp with time zone",
  });
  assert.equal(h.pg.asked().at(-1)?.sql, `select * from ${table}`);

  const output = join(h.dir, "rows.json");
  const { rows, bytes } = await h.ok("query", "select 1", "--output", output);
  const saved = readFileSync(output, "utf8");
  assert.deepEqual([rows, bytes], [1, Buffer.byteLength(saved)]);
  assert(saved.includes('"doc":{"n":12345678901234567890,"p":1.50,"s":"é"}'));
  assert(saved.includes('"null":null,"word":"null"}'));
});

test("parameters reach the database as they were written", async (t) => {
  const h = await fixture(t);
  await h.add(h.pg.uri());
  writeFileSync(join(h.dir, "q.sql"), "-- a comment\nselect $1");
  const params = '[9007199254740993, 1.50, null, true, "x", {"a": 1.10}, ["a,b", null]]';
  writeFileSync(join(h.dir, "p.json"), params);
  await h.ok("query", "--sql-file", "q.sql", "--params-file", "p.json");
  assert.deepEqual(h.pg.asked().at(-1), {
    client: h.pg.asked().at(-1)?.client,
    mark: "",
    sql: "-- a comment\nselect $1",
    params: ["9007199254740993", "1.50", null, "true", "x", '{"a":1.10}', '{"a,b",NULL}'],
  });
  for (const wrong of ["{}", "7", "[1"])
    assert.match(await h.error("InputInvalid", "query", "x", "--params", wrong), /JSON array/);
  for (const args of [["query"], ["query", "x", "--sql-file", "q.sql"], ["query", "--sql", "x"]]) {
    const { code, stdout, stderr } = await h.run(...args);
    assert.deepEqual([code, stdout], [1, ""]);
    assert.match(stderr, /sql|Unknown option/);
  }
});

test("an array is written for the type of its parameter", async (t) => {
  const h = await fixture(t, {
    types: (sql) => (sql.match(/\d+/g) ?? []).map(Number),
    query: () => ({ tag: "INSERT 0 1" }),
  });
  await h.add(h.pg.uri());
  const sent = async (type: number, value: string) => {
    const { affected } = await h.ok("query", `insert ${type}`, "--params", `[${value}]`);
    assert.equal(affected, 1);
    const [last] = h.pg.asked().slice(-1);
    assert.equal(last?.sql, `insert ${type}`);
    return last.params[0];
  };
  const nested = '[[1.50,"a"],{"b":[]},null]';
  for (const json of [114, 3802, 20001])
    for (const value of ["[]", nested]) assert.equal(await sent(json, value), value);
  for (const array of [3807, 20002]) {
    assert.equal(await sent(array, "[]"), "{}");
    assert.equal(await sent(array, nested), '{"[1.50,\\"a\\"]","{\\"b\\":[]}",NULL}');
  }
  for (const array of [1009, 1016, 20003])
    assert.equal(await sent(array, '["1",null]'), '{"1",NULL}');
  // Asking for the type takes a round trip, so only an array may cost one.
  const before = h.pg.described();
  await h.ok("query", "insert 3802", "--params", '[{"a":[]}]');
  assert.equal(h.pg.described(), before);
});

test("a result has limits, and the database is never asked for much more", async (t) => {
  let rows: (string | null)[][] = [];
  let columns = [column("n", 25), column("n", 25), column("n_2", 25)];
  const h = await fixture(t, { query: () => ({ columns, rows }) });
  await h.add(h.pg.uri());
  const numbered = (count: number) =>
    Array.from({ length: count }, (_, i) => [String(i), "b", null]);
  const asked = async (...args: string[]) => {
    h.pg.fetches.length = 0;
    const found = await h.ok("query", "select", ...args);
    // Runnel's own statements ask for up to two rows.
    return { ...found, fetches: h.pg.fetches.filter((limit) => limit > 2) };
  };
  rows = numbered(100);
  assert.deepEqual((await asked()).truncated, false);
  rows = numbered(101);
  const first = await asked();
  assert.deepEqual([first.rows.length, first.truncated, first.fetches], [100, "rows", [101]]);
  rows = numbered(5000);
  const most = await asked("--limit", "1000");
  assert.deepEqual([most.rows.length, most.truncated], [1000, "rows"]);
  assert.equal(
    most.fetches.reduce((sum: number, limit: number) => sum + limit),
    1001
  );
  await h.error("InputInvalid", "query", "x", "--limit", "1001");

  const output = join(h.dir, "rows.json");
  const summary = await h.ok("query", "x", "--limit", "2", "--output", output);
  assert.deepEqual([summary.rows, summary.truncated], [2, "rows"]);
  assert.deepEqual(
    summary.columns.map(({ name }: { name: string }) => name),
    ["n", "n_3", "n_2"]
  );
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8"))[1], { n: "1", n_3: "b", n_2: null });
  await h.error("OutputExists", "query", "x", "--output", output);

  columns = [column("n", 25)];
  rows = Array.from({ length: 1000 }, () => ["x".repeat(100_000)]);
  const large = await asked("--limit", "1000");
  assert.deepEqual([large.rows.length, large.truncated], [5, "bytes"]);
  assert.equal(large.fetches.length, 1);
  rows = [["x".repeat(17 * 1024 * 1024)]];
  assert.match(await h.error("ResultTooLarge", "query", "x"), /write may already have happened/);

  columns = [column("doc", 3802)];
  rows = [["[".repeat(5000) + "]".repeat(5000)]];
  assert.match(await h.error("ResultInvalid", "query", "x"), /write may already have happened/);
  // It isn't JSON, so this only works while nobody tries to read it.
  const giant = ["[".repeat(14 * 1024 * 1024)];
  for (const [before, limit, truncated] of [
    [0, "100", "bytes"],
    [2, "100", "bytes"],
    [2, "2", "rows"],
  ] as const) {
    rows = [...Array.from({ length: before }, () => ["1"]), giant, ["1"]];
    const cut = await h.ok("query", "x", "--limit", limit);
    assert.deepEqual([cut.rows.length, cut.truncated], [before, truncated]);
  }
  columns = [column("n", 25)];
  rows = numbered(1);
  await h.ok("query", "x");
});

test("statements without rows say how many they changed, if the database does", async (t) => {
  const h = await fixture(t, {
    query: (sql) => ({ tag: sql, notices: sql === "DO" ? 2000 : 0 }),
  });
  await h.add(h.pg.uri());
  const { env, connection, db, ...changed } = await h.ok("query", "UPDATE 2");
  assert.deepEqual([env, connection, db], ["work", "app", "shop"]);
  assert.deepEqual(changed, { columns: [], rows: [], truncated: false, affected: 2 });
  assert.equal((await h.ok("query", "INSERT 0 12")).affected, 12);
  for (const tag of ["CREATE TABLE", "SELECT 2", "FETCH 1"])
    assert(!("affected" in (await h.ok("query", tag))));
  // 20 MB of notices are no part of the result.
  assert.deepEqual((await h.ok("query", "DO")).rows, []);
});

test("the database explains rejected SQL, and never with a part of the connection string", async (t) => {
  const password = "p@ss/w%rd";
  const answers: Record<string, Answer> = {
    hint: failing("42703", "no such column", { H: `Perhaps ${password}.` }),
    typo: failing("42703", 'column "nmae" does not exist', { P: "13", H: 'Perhaps "name".' }),
    "select '🐘',\n nmae": failing("42703", 'column "nmae" does not exist', { P: "14" }),
    unique: failing("23505", 'violates "users_email"', { D: "Key (email)=(row value) exists." }),
    unknown: failing("42883", "no such function", { D: "There is one with two arguments." }),
    denied: failing("42501", "permission denied for table hidden_name"),
    broken: failing("XX000", "cache lookup failed for secret_thing"),
    clash: failing("40001", "could not serialize"),
    commit: { tag: "INSERT 0 1", commitError: { code: "23503", message: "still referenced" } },
    long: failing("42601", "y".repeat(2000)),
  };
  for (const [name, leak] of Object.entries({
    plain: password,
    encoded: encodeURIComponent(password),
    upper: password.toUpperCase(),
  }))
    answers[name] = failing("42703", `column "${leak}" does not exist`);
  const h = await fixture(t, { password, query: (sql) => answers[sql] ?? {} });
  assert((await h.add(h.pg.uri())).ok);
  const said = (code: string, sql: string) => h.error(code, "query", sql);
  assert.equal(
    await said("QueryInvalid", "typo"),
    'column "nmae" does not exist (line 1, column 5). Perhaps "name".'
  );
  assert.equal(
    await said("QueryInvalid", "select '🐘',\n nmae"),
    'column "nmae" does not exist (line 2, column 2: nmae).'
  );
  assert.equal(await said("ConstraintViolated", "unique"), 'violates "users_email".');
  assert.equal(await said("ConstraintViolated", "commit"), "still referenced.");
  assert.equal(
    await said("QueryInvalid", "unknown"),
    "no such function. There is one with two arguments."
  );
  assert.equal(await said("PermissionDenied", "denied"), ERRORS.PermissionDenied);
  assert.equal(await said("DatabaseFailed", "broken"), ERRORS.DatabaseFailed);
  assert.match(await said("DatabaseFailed", "clash"), /Run it again/);
  assert((await said("QueryInvalid", "long")).length < 600);
  for (const name of ["plain", "encoded", "upper", "hint"])
    assert.equal(await said("QueryInvalid", name), ERRORS.QueryInvalid);
  const [latest] = (await h.ok("history")).entries;
  const { timestamp, durationMs, ...entry } = latest;
  assert.deepEqual(entry, {
    operation: "query",
    env: "work",
    connection: "app",
    error: "QueryInvalid",
  });
  assert.doesNotMatch(readFileSync(h.file("history.jsonl"), "utf8"), /nmae|users_email/);
});

test("a client is clean before anyone else gets it, and COPY can't occupy one", async (t) => {
  const h = await fixture(t, {
    query: (sql) => (sql.startsWith("copy") ? { copy: sql === "copy in" ? "in" : "out" } : {}),
  });
  await h.add(h.pg.uri());
  await h.ok("tables");
  await h.ok("query", "set role other");
  await h.ok("query", "select 1");
  const from = h.pg.statements.findIndex(({ sql }) => sql === "set role other");
  const later = h.pg.statements.slice(from + 1);
  assert.equal(later[0]?.sql, "discard all");
  assert.equal(later[0]?.client, h.pg.statements[from]?.client);
  assert.equal(h.pg.statements[from]?.client, h.pg.statements[from - 1]?.client);
  assert.match(await h.error("QueryInvalid", "query", "begin"), /can't leave a transaction open/);
  await until(() => h.pg.statements.some(({ sql }) => sql === "rollback"));
  for (const copy of ["copy in", "copy out"]) {
    const gone = once(h.pg.events, "close");
    assert.match(await h.error("QueryInvalid", "query", copy), /COPY/);
    await gone;
  }
  await h.ok("query", "select 1");
});

for (const runs of [true, "queued"] as const)
  test(`Ctrl+C ends a ${runs === true ? "running" : "queued"} statement in the database`, async (t) => {
    const h = await fixture(t, { query: () => ({ runs }) });
    await h.add(h.pg.uri());
    const running = once(h.pg.events, "running");
    const cancelled = once(h.pg.events, "cancel");
    const { child, done } = h.start(["query", "select pg_sleep(60)"], "");
    const [client] = await running;
    const closed = new Promise<void>((resolve) =>
      h.pg.events.on("close", (id) => id === client && resolve())
    );
    // Windows has no signals to send, and there the lost terminal connection cancels as well.
    child.kill("SIGINT");
    await done;
    assert.deepEqual(await cancelled, [client]);
    await closed;
    await until(async () => (await h.ok("history")).entries[0].error === "Cancelled");
  });

for (const [when, type, thinks, batches] of [
  ["Runnel asks for a parameter's type", 1016, "insert", 0],
  ["Runnel asks what is behind the type", 20003, TYPE_STEPS, 0],
  ["Runnel fetches the rows", 0, undefined, 1],
] as const)
  test(`Ctrl+C while ${when} keeps the statement from going on`, async (t) => {
    const release = Promise.withResolvers<void>();
    const rows = Array.from({ length: 500 }, () => ["1"]);
    const h = await fixture(t, {
      types: () => [type],
      thinks: (sql) => (sql === thinks ? release.promise : undefined),
      query: () => ({
        columns: [column("n", 25)],
        rows,
        ...(batches ? { until: release.promise } : {}),
      }),
    });
    await h.add(h.pg.uri());
    const running = once(h.pg.events, "running");
    const cancelled = once(h.pg.events, "cancel");
    const params = batches ? "[]" : '[["ok"]]';
    const { child, done } = h.start(["query", "insert", "--params", params, "--limit", "500"], "");
    const [client] = await running;
    const closed = new Promise<void>((resolve) =>
      h.pg.events.on("close", (id) => id === client && resolve())
    );
    child.kill("SIGINT");
    await Promise.all([done, cancelled]);
    // The answer was on its way when the request to cancel came, so nothing was cancelled.
    release.resolve();
    await closed;
    // Without the rest of the messages, the database undoes what it did.
    assert.equal(h.pg.fetches.filter((limit) => limit > 2).length, batches);
    assert.equal(h.pg.asked().length, batches);
  });

test("a request to cancel that comes before its statement is repeated", async (t) => {
  const h = await fixture(t, { query: () => ({ runs: true, deaf: 1 }) });
  await h.add(h.pg.uri());
  const running = once(h.pg.events, "running");
  const { child, done } = h.start(["query", "x"], "");
  const [client] = await running;
  const closed = new Promise<void>((resolve) =>
    h.pg.events.on("close", (id) => id === client && resolve())
  );
  let requests = 0;
  h.pg.events.on("cancel", () => requests++);
  child.kill("SIGINT");
  await Promise.all([done, closed]);
  assert.equal(requests, 2);
});

test("nobody waits for a client that a cancelled command left behind", async (t) => {
  const release = Promise.withResolvers<void>();
  const h = await fixture(t, {
    query: (sql) => (sql === "long" ? { until: release.promise } : { runs: "queued" }),
  });
  await h.add(h.pg.uri());
  let running = once(h.pg.events, "running");
  const long = h.start(["query", "long"], "");
  await running;
  running = once(h.pg.events, "running");
  const cancelled = once(h.pg.events, "cancel");
  const order: string[] = [];
  const { child, done } = h.start(["query", "queued"], "");
  const [client] = await running;
  h.pg.events.on("close", (id) => id === client && order.push("closed"));
  child.kill("SIGINT");
  await cancelled;
  release.resolve();
  await long.done;
  order.push("answered");
  await done;
  // The cancelled one gets half a second to stop before its connection closes.
  await until(() => order.length === 2);
  assert.deepEqual(order, ["answered", "closed"]);
});

test("stopping waits until a running statement has ended in the database", async (t) => {
  const h = await fixture(t, { query: () => ({ runs: "queued" }) });
  await h.add(h.pg.uri());
  const running = once(h.pg.events, "running");
  const { done } = h.start(["query", "x"], "");
  const [client] = await running;
  const cancelled = once(h.pg.events, "cancel");
  const closed = new Promise<number>((resolve) =>
    h.pg.events.on("close", (id) => id === client && resolve(Date.now()))
  );
  await h.ok("server", "stop");
  assert.deepEqual(await cancelled, [client]);
  // A process that just exits drops the connection at once.
  const { mtimeMs } = statSync(h.file("history.jsonl"));
  assert((await closed) - mtimeMs > 300);
  await done;
});

test("without a database in the string, the user's own is found, and postgres is the last choice", async (t) => {
  const own = await fixture(t, { databases: ["agent", "postgres"], closed: ["postgres"] });
  const added = await own.add(own.pg.uri(""));
  assert.deepEqual(added.data?.databases, ["agent", "postgres"]);
  assert.deepEqual(
    own.pg.startups.map(({ database }) => database),
    ["postgres", "agent"]
  );
  assert.equal((await own.ok("tables")).db, "agent");

  const single = await postgres(t, { databases: ["postgres"] });
  await own.add(single.uri(""), "single");
  assert.equal((await own.ok("tables", "-c", "single")).db, "postgres");

  const named = await own.add(own.pg.uri("/postgres"), "named");
  assert.equal(named.error.code, "DatabaseNotFound");
  assert.match(named.error.message, /connection string names/);
});

test("connecting fails with a reason and without the database's words", async (t) => {
  const h = await fixture(t, { password: "right" });
  const wrong = await h.add(h.pg.uri("/shop", "wrong"));
  assert.deepEqual(wrong.error.code, "AuthenticationFailed");
  assert.doesNotMatch(wrong.error.message, /wrong|no entry/);
  for (const mode of ["require", "verify-full"]) {
    const { error } = await h.add(h.pg.uri(`/shop?sslmode=${mode}`));
    assert.equal(error.code, "DatabaseUnavailable");
    assert.match(error.message, /encrypted/);
  }
  assert.equal(h.pg.startups.length, 1);
  const requests = h.pg.encryptionRequests();
  assert((await h.add(h.pg.uri("/shop?sslmode=disable"))).ok);
  assert.equal(h.pg.encryptionRequests(), requests);

  for (const [code, said, rest, message] of [
    ["ConnectionInvalid", "42704", "?options=x", /options in the connection string/],
    ["ConnectionInvalid", "22023", "?options=x", /options in the connection string/],
    ["DatabaseUnavailable", "42P01", "", /answered/],
    ["DatabaseUnavailable", "57P03", "?options=x", /answered/],
  ] as const) {
    const refusing = await postgres(t, { refuses: { code: said, message: "secret_word" } });
    const { error } = await h.add(refusing.uri(`/shop${rest}`), said);
    assert.equal(error.code, code);
    assert.match(error.message, message);
    assert.doesNotMatch(error.message, /secret_word/);
  }
});

test("channel_binding=require is kept, or nothing is sent", async (t) => {
  const uri = "/shop?channel_binding=require";
  const h = await fixture(t, { password: "right" });
  const trusting = await postgres(t);
  for (const pg of [h.pg, trusting]) {
    const { error } = await h.add(pg.uri(uri));
    assert.equal(error.code, "DatabaseUnavailable");
    assert.match(error.message, /channel_binding=require/);
    assert.equal(pg.passwords() + pg.statements.length, 0);
  }
  assert((await h.add(h.pg.uri("/shop?channel_binding=prefer"))).ok);
});

/** The codes of authentication requests. */
const [WELCOME, CLEARTEXT, MD5, SASL, CONTINUE, FINAL] = [0, 3, 5, 10, 11, 12];
const PLUS = "SCRAM-SHA-256-PLUS\0SCRAM-SHA-256\0\0";
const PLAIN = "SCRAM-SHA-256\0\0";
type Script = NonNullable<NonNullable<Parameters<typeof postgres>[1]>["login"]>;
/** A server that asks for these one by one, whatever it hears, and then lets anyone in. */
const asking =
  (...requests: [code: number, text?: string][]): Script =>
  async (server) => {
    for (const request of requests) {
      const heard = server.heard();
      server.ask(request);
      await heard;
    }
    server.welcome();
  };

test("no order of login requests gets around channel_binding=require", async (t) => {
  const logins: Record<string, [login: Script, answers: number]> = {
    cleartext: [asking([CLEARTEXT]), 0],
    md5: [asking([MD5, "salt"]), 0],
    "plain SCRAM": [asking([SASL, PLAIN]), 0],
    "cleartext after an offer": [asking([SASL, PLUS], [CLEARTEXT]), 1],
    "md5 after an offer": [asking([SASL, PLUS], [MD5, "salt"]), 1],
    "a second, plain offer": [asking([SASL, PLUS], [SASL, PLAIN]), 1],
    "a second offer": [asking([SASL, PLUS], [SASL, PLUS]), 1],
    "no proof": [asking([SASL, PLUS]), 1],
    "a proof too early": [asking([SASL, PLUS], [FINAL, "v=eA=="]), 1],
    "a proof first": [async (server) => server.ask([FINAL, "v=eA=="], [WELCOME]), 0],
    "a challenge first": [asking([CONTINUE, "r=x,s=eA==,i=4096"]), 0],
    "an offer and another one at once": [
      async (server) => server.ask([SASL, PLUS], [SASL, PLAIN]),
      0,
    ],
    "an offer and a cleartext request at once": [
      async (server) => server.ask([SASL, PLUS], [CLEARTEXT]),
      0,
    ],
    "no login": [async (server) => server.welcome(), 0],
    "not even a word about the login": [async (server) => server.skip(), 0],
    "an offer that is never finished": [
      async (server) => {
        const heard = server.heard();
        server.ask([SASL, PLUS]);
        await heard;
        server.skip();
      },
      1,
    ],
    "an offer that nobody waits for": [async (server) => server.skip([SASL, PLUS]), 0],
  };
  const h = await fixture(t);
  await Promise.all(
    Object.entries(logins).map(async ([name, [login, answers]], index) => {
      const pg = await postgres(t, { login, tls: certificate("RSA with SHA-256") });
      const uri = pg.uri("/shop?sslmode=require&channel_binding=require");
      const { ok, error } = await h.add(uri, `c${index}`);
      assert(!ok, name);
      assert.equal(error.code, "DatabaseUnavailable", name);
      assert.match(error.message, /channel_binding=require|rules of a login/, name);
      assert.deepEqual([pg.passwords(), pg.statements.length], [answers, 0], name);
    })
  );
});

test("a login isn't started over or left out, even without channel_binding=require", async (t) => {
  const h = await fixture(t);
  const silent = await postgres(t, { login: async (server) => server.skip() });
  assert.match((await h.add(silent.uri(), "silent")).error.message, /rules of a login/);
  assert.equal(silent.statements.length, 0);
  const again: Record<string, [code: number, text?: string]> = {
    cleartext: [CLEARTEXT],
    scram: [SASL, PLAIN],
  };
  for (const [name, request] of Object.entries(again)) {
    const login = asking([SASL, PLUS], request);
    const pg = await postgres(t, { login, tls: certificate("RSA with SHA-256") });
    const { error } = await h.add(pg.uri(), name);
    assert.match(error.message, /rules of a login/);
    assert.deepEqual([pg.passwords(), pg.startups.length], [1, 1]);
  }
});

test("a login that Runnel doesn't know ends nothing but itself", async (t) => {
  const h = await fixture(t);
  const { pid } = await h.ok("server", "status");
  const pg = await postgres(t, { login: asking([7]) });
  const { error } = await h.add(pg.uri());
  assert.equal(error.code, "AuthenticationFailed");
  assert.match(error.message, /Kerberos/);
  assert.equal((await h.ok("server", "status")).pid, pid);
});

test("a certificate that can't be bound to costs neither the login nor TLS", async (t) => {
  const h = await fixture(t);
  for (const algorithm of ["RSA with SHA-256", "RSA-PSS", "Ed25519"] as const) {
    const usable = algorithm === "RSA with SHA-256";
    let first = "";
    const login: Script = async (server) => {
      const heard = server.heard();
      server.ask([SASL, PLUS]);
      first = await heard;
      server.welcome();
    };
    const pg = await postgres(t, { login, tls: certificate(algorithm) });
    const name = algorithm.replaceAll(" ", "-");
    for (const mode of ["prefer", "require"]) {
      const { ok, error } = await h.add(pg.uri(`/shop?sslmode=${mode}`), `${name}-${mode}`);
      assert(ok, JSON.stringify(error));
      // "n" says that the client can't bind.
      assert.match(first, usable ? /p=tls-server-end-point,,/ : /^SCRAM-SHA-256\0.*n,,/s);
    }
    assert.equal(pg.encrypted(), pg.startups.length);
    if (usable) continue;
    const answers = pg.passwords();
    const { error } = await h.add(pg.uri("/shop?channel_binding=require"), `${name}-bound`);
    assert.match(error.message, /certificate .* channel_binding=disable/);
    assert.equal(pg.passwords(), answers);
    assert.equal(pg.encrypted(), pg.startups.length);
  }
});

test("a failed channel binding is no wrong password and no reason to drop TLS", async (t) => {
  const h = await fixture(t);
  for (const [code, message] of [
    ["XX000", /certificate .* channel_binding=disable/],
    ["28000", /doesn't end at the database.* channel_binding=disable/],
    ["28P01", /username or password/],
  ] as const) {
    const login: Script = async (server) => {
      const heard = server.heard();
      server.ask([SASL, PLUS]);
      await heard;
      server.fail({ code, message: "secret_word" });
    };
    const pg = await postgres(t, { login, tls: certificate("RSA with SHA-256") });
    const { error } = await h.add(pg.uri("/shop?sslmode=prefer"), code);
    assert.match(error.message, message);
    assert.doesNotMatch(error.message, /secret_word/);
    assert.deepEqual([pg.startups.length, pg.encrypted()], [1, 1]);
  }
});

test("nothing but the connection string decides how to connect", async (t) => {
  const h = harness(t);
  const pg = await postgres(t);
  Object.assign(h.env, {
    HOME: h.dir,
    PGHOST: "elsewhere.invalid",
    PGUSER: "somebody",
    PGPASSWORD: "ambient",
    PGOPTIONS: "-c role=somebody",
    PGSSLMODE: "verify-full",
    PGAPPNAME: "somebody",
  });
  writeFileSync(join(h.dir, ".pgpass"), "*:*:*:*:ambient\n", { mode: 0o600 });
  const { api } = await h.pair();
  const uri = pg.uri(
    "/shop?options=project%3Da&application_name=x&statement_timeout=1&client_encoding=x"
  );
  assert((await api("connection add", { env: "a", connection: "b", uri })).ok);
  const { client_encoding, ...startup } = pg.startups[0] ?? {};
  assert.deepEqual(startup, {
    user: "agent",
    database: "shop",
    options: "project=a",
    application_name: "runnel",
  });
  assert.match(String(client_encoding), /^'?utf-?8'?$/i);
});

test("a connection string is read as psql reads it, or refused without an echo", () => {
  const read = (uri: string) => {
    const { host, port, user, password, database, shown, sslmode } = readUri(uri);
    return { host, port, user, password, database, shown, sslmode };
  };
  const base = { host: "db", port: 5432, user: "me", password: "", database: "app", shown: "db" };
  const prefer = { ...base, sslmode: "prefer" };
  assert.deepEqual(read("postgres://me@db/app"), prefer);
  assert.deepEqual(read("postgresql://me:p%40ss@db:6432/app?sslmode=require"), {
    ...base,
    password: "p@ss",
    port: 6432,
    shown: "db:6432",
    sslmode: "require",
  });
  assert.deepEqual(read("postgres://x/y?host=db&user=me&password=a+b&dbname=app&port=1"), {
    ...prefer,
    password: "a+b",
    port: 1,
    shown: "db:1",
  });
  assert.deepEqual(read("postgres://me@/app?host=/var/run/postgresql"), {
    ...prefer,
    host: "/var/run/postgresql",
    shown: "unix:postgresql",
  });
  assert.deepEqual(read("postgres://me@[::1]:7/app"), {
    ...prefer,
    host: "::1",
    port: 7,
    shown: "[::1]:7",
  });
  const nobody = read("postgres://db");
  assert.deepEqual([nobody.user, nobody.database], [userInfo().username, undefined]);
  assert.equal(read("postgres://me@db/app?ssl=true").sslmode, "require");
  assert.equal(read("postgres://me@db/app?sslrootcert=system").sslmode, "verify-full");
  assert.equal(read("postgres://me@db/app?sslmode=disable&sslmode=require").sslmode, "require");
  assert.equal(read("postgres://me:a,b@db/app").password, "a,b");
  assert.equal(readUri("postgres://me@db/app").channelBinding, "prefer");
  const refused = (uri: string, message: RegExp) =>
    assert.throws(() => readUri(uri), { code: "ConnectionInvalid", message }, uri);
  for (const uri of [
    "postgres://me:hunter2@one,two/app",
    "postgres://me:a,b@one:1,two:2",
    "postgres://one,two?user=me",
    "postgres://me:hunter2@db/app?host=one,two",
  ])
    refused(uri, /one Postgres host/);
  const refusedWith = (query: string, message: RegExp) =>
    refused(`postgres://me@db/app?${query}`, message);
  for (const typo of [
    ...["sslmod=require", "SSLMODE=require", "sslcrl=/x", "requires_ssl=1", "REQUIRESSL=1"],
    ...["gssencmod=require", "channel_bind=require", "channelBinding=require"],
  ])
    refusedWith(typo, /safe connection/);
  for (const name of ["require_auth", "requirepeer", "service", "min_protocol_version"])
    refusedWith(`${name}=x`, new RegExp(`can't do what ${name} asks for`));
  for (const value of ["1", "require", "on", "false", ""])
    refusedWith(`ssl=${value}`, /ssl only takes true/);
  for (const value of ["", "REQUIRE", "require&sslmode="])
    refusedWith(`sslmode=${value}`, /sslmode takes/);
  for (const value of ["yes", "", "require&channel_binding="])
    refusedWith(`channel_binding=${value}`, /channel_binding takes/);
  for (const value of ["require", "", "prefer&gssencmode=require"])
    refusedWith(`gssencmode=${value}`, /GSSAPI/);
  for (const [query, sslmode] of [
    ["requiressl=1", "require"],
    ["sslmode=disable&ssl=true", "require"],
    ["sslmode=disable&requiressl=1", "require"],
    ["ssl=true&sslmode=disable", "disable"],
    ["sslmode=require&requiressl=0", "prefer"],
    ["gssencmode=disable&schema=app&pgbouncer=true&connection_limit=1", "prefer"],
  ])
    assert.equal(read(`postgres://me@db/app?${query}`).sslmode, sslmode, query);

  for (const uri of [
    "postgres://me:hunter2/x@db/app",
    "postgres://me:hunter2?x@db/app",
    "postgres://me:hunter2#x@db/app",
    "postgres://me:hunter2%@db/app",
    "postgres://me:hunter2@db/app?x=me@y",
    "postgres://me:hunter2@db/app#x",
    "postgres://me:hunter2@db:99999/app",
    "postgres://me:hunter2@db/app?port=0",
    "postgres://me:hunter2@db/app?sslmode=no-verify",
    "postgres://me:hunter2@db/app?sslrootcert=ca.pem",
    "postgres://me:hunter2 @db/app",
  ])
    assert.throws(
      () => readUri(uri),
      (error: RunnelError) => error.code === "ConnectionInvalid" && !/hunter2/.test(error.message),
      uri
    );
});

test("numbers keep their digits through JSON", () => {
  for (const text of ['{"a":[1,-0,1.50,1E5,12345678901234567890,0.1],"b":"1.50"}', "1.0", "[]"])
    assert.equal(JSON.stringify(parseExact(text)), text);
  assert.throws(() => parseExact("[1,]"));
  // What a script calculates with. Only a number that would be rounded isn't one.
  const plain =
    '{"a":[1.50,-0.0,1E5,100,0.1,123456789012345000,1.7976931348623157e308],"b":"1.50"}';
  assert.deepEqual(parseNumbers(plain), JSON.parse(plain));
  for (const text of ["12345678901234567890", "0.12345678901234567890", "1e400", "1e-400"]) {
    assert.equal(typeof parseNumbers(text), "object");
    for (const result of [text, `[${text}]`, `{"a":1,"b":-${text}}`])
      assert.equal(JSON.stringify(parseResult(JSON.stringify(parseNumbers(result)))), result);
  }
  for (const text of ["-0", "[-0]", '{"a":-0,"b":0}'])
    assert.equal(JSON.stringify(parseResult(text)), text);
});

test("each kind of database names the commands of the other", async (t) => {
  const h = await fixture(t);
  const mongo = await mongod(t);
  assert((await h.add(h.pg.uri())).ok);
  await h.add(mongo.uri, "mongo");
  for (const [other, ...command] of [
    ["collections", "tables", "-c", "mongo"],
    ["find", "query", "select 1", "-c", "mongo"],
    ["tables", "collections", "-c", "app"],
    ["query", "find", "items", "-c", "app"],
  ] as const)
    assert.match(
      await h.error("OperationUnsupported", ...command),
      new RegExp(
        `^${command.at(-1) === "app" ? "Postgres" : "MongoDB"} .* Use runnel ${other} instead`
      )
    );
  assert.match(
    await h.error("InputInvalid", "describe", "items", "--format", "json", "-c", "app"),
    /--format is for document databases/
  );
  assert.match(await h.error("TableNotFound", "describe", "itms", "-c", "app"), /runnel tables/);
  assert.equal(h.pg.asked().length, 0);
  // A description larger than what Runnel reads isn't a missing table.
  const huge = await postgres(t, { describe: () => ({ values: "x".repeat(2 ** 20) }) });
  await h.add(huge.uri(), "huge");
  assert.equal(
    await h.error("ResultTooLarge", "describe", "items", "-c", "huge"),
    ERRORS.ResultTooLarge
  );
  // Only a name that can't be one is an unknown table. A failure of Runnel's own SQL isn't.
  const broken = await postgres(t, {
    describe: (table) => ({ error: { code: table, message: "no" } }),
  });
  await h.add(broken.uri(), "broken");
  await h.error("TableNotFound", "describe", "42601", "-c", "broken");
  await h.error("QueryInvalid", "describe", "42703", "-c", "broken");
});

test("no credential in output, files or process arguments", async (t) => {
  const password = "hunter2-é/ü";
  const h = await fixture(t, {
    password,
    query: (sql) => (sql === "wait" ? { runs: true } : failing("42601", `near "${sql}"`)),
  });
  const secrets = [password, encodeURIComponent(password), "postgres://"];
  const check = (text: string) => {
    for (const secret of secrets) assert(!text.includes(secret), "Credential leaked");
  };
  check(JSON.stringify(await h.add(h.pg.uri())));
  const commands = [
    ["databases"],
    ["tables"],
    ["describe", "items"],
    ["describe", password],
    ["query", password],
    ["query", h.pg.uri()],
    ["query", "x", "--output", join(h.dir, "never.json")],
    ["query", "x", "-d", h.pg.uri()],
    ["connection", "list"],
    ["history"],
  ];
  for (const command of commands) {
    const { stdout, stderr } = await h.run(...command);
    check(stdout + stderr);
  }
  assert(!existsSync(join(h.dir, "never.json")));
  const running = once(h.pg.events, "running");
  const { child, done } = h.start(["query", "wait"], "");
  await running;
  if (process.platform !== "win32")
    check(
      execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes(h.pkg))
        .join("\n")
    );
  child.kill("SIGINT");
  const { stdout, stderr } = await done;
  check(stdout + stderr);
  for (const entry of readdirSync(h.dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    // The stand-in for the operating system's credential storage is where it belongs.
    if (!entry.isFile() || entry.name === "keyring.json" || path.startsWith(h.pkg)) continue;
    // Windows doesn't let anyone else read the lock.
    if (entry.name.startsWith("lock")) continue;
    check(readFileSync(path, "utf8"));
  }
});
