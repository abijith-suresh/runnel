import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ERRORS } from "../src/protocol.ts";
import { harness, lifeline, until } from "./harness.mts";
import { mongod } from "./mongod.mts";
import { type Answer, cancelKey, postgres } from "./postgres.mts";

const column = (name: string, type: number) => ({ name, type });
const failing = (code: string, message: string, fields = {}): Answer => ({
  error: { code, message, ...fields },
});

async function fixture(t: TestContext, options: Parameters<typeof postgres>[1] = {}) {
  const pg = await postgres(t, options);
  const h = harness(t);
  const { api } = await h.pair();
  const add = async (uri: string, connection = "app") => {
    const reply = await api("connection add", { env: "work", connection, uri });
    assert(reply.ok, JSON.stringify(reply));
  };
  await add(pg.uri());
  const path = h.file("entry.mjs");
  const args = ["run", path, "-c", "app"];
  const write = (body: string) =>
    writeFileSync(
      path,
      `import assert from "node:assert/strict";
      import { writeFileSync } from "node:fs";
      export default async ({ db, connect, args, signal, bson }) => { ${body} }`
    );
  const script = async (body: string, ...more: string[]) => {
    write(body);
    return (await h.ok(...args, ...more)).value;
  };
  return { ...h, pg, add, args, write, script };
}

test("a script queries, and holds a transaction on one client", async (t) => {
  const h = await fixture(t, {
    query: (sql) => {
      if (sql === "two") return { columns: [column("n", 23), column("n", 25)], rows: [["1", "b"]] };
      if (sql.startsWith("select"))
        return {
          columns: [column("id", 20), column("at", 1184)],
          rows: [["9007199254740993", "x"]],
        };
      return { tag: sql === "insert $1" ? "INSERT 0 3" : sql.toUpperCase() };
    },
  });
  const value = await h.script(
    `const one = await db.query("select $1", [args.id]);
    const array = await db.query({ text: "two", rowMode: "array" });
    const named = await db.query("two");
    const client = await db.connect();
    try {
      await client.query("begin");
      const written = await client.query("insert $1", [null]);
      await client.query("commit");
      return { one, array: array.rows, named: named.rows, written, bson: bson === undefined };
    } finally {
      client.release();
    }`,
    ...["--args", '{"id":7}']
  );
  const { one, ...rest } = value;
  const { fields, ...first } = one;
  assert.deepEqual(first, {
    command: "SELECT",
    rowCount: 1,
    rows: [{ id: "9007199254740993", at: "x" }],
  });
  assert.deepEqual([fields[0].name, fields[0].dataTypeID], ["id", 20]);
  assert.deepEqual(rest, {
    array: [[1, "b"]],
    named: [{ n: "b" }],
    written: { command: "INSERT", rowCount: 3, rows: [], fields: [] },
    bson: true,
  });
  const asked = h.pg.asked();
  assert.deepEqual(asked[0]?.params, ["7"]);
  const transaction = asked.slice(-3);
  assert.deepEqual(
    transaction.map(({ sql }) => sql),
    ["begin", "insert $1", "commit"]
  );
  assert.equal(new Set(transaction.map(({ client }) => client)).size, 1);
  // Nothing was left running, so the server had nothing to end.
  assert.deepEqual(h.pg.ended, []);
  assert.match(
    await h.error("InputInvalid", ...h.args, "--format", "json"),
    /--format is for document databases/
  );
});

test("a script reads values as query has them, but with bytes and calculable numbers", async (t) => {
  const columns = [
    ...[column("big", 20), column("amount", 1700), column("ratio", 701), column("none", 701)],
    ...[column("yes", 16), column("doc", 3802), column("bigs", 1016), column("at", 1184)],
    ...[column("bytes", 17), column("moods", 20003), column("docs", 20002), column("empty", 25)],
    ...[column("odd", 99999), column("escaped", 17)],
  ];
  const row = [
    ...["9007199254740993", "1.50", "0.1", "NaN", "t"],
    '{"n": 12345678901234567890, "p": 1.50, "e": 1e2, "z": 0.000}',
    ...["{9007199254740993,NULL}", "2026-01-02 03:04:05.123456+00", "\\x00ff", "{sad,NULL}"],
    ...['{"{\\"a\\": 1.50}"}', null, "(1,2)", "a\\\\\\377"],
  ];
  const h = await fixture(t, { query: () => ({ columns, rows: [row, row] }) });
  h.write(`const { rows: [, row] } = await db.query("select");
    assert.deepEqual([...row.bytes, ...row.escaped], [0, 255, 97, 92, 255]);
    assert(Number.isNaN(row.none));
    assert.deepEqual([row.doc.p, row.doc.e, row.doc.z, row.docs[0].a], [1.5, 100, 0, 1.5]);
    assert.throws(() => row.doc.n + 1);
    // It is written as it was read.
    await db.query("insert $1", [row.doc]);
    await db.query("again");
    delete row.none;
    return row;`);
  const { stdout } = await h.run(...h.args);
  const text = [
    '{"big":"9007199254740993","amount":"1.50","ratio":0.1,"yes":true',
    '"doc":{"n":12345678901234567890,"p":1.5,"e":100,"z":0},"bigs":["9007199254740993",null]',
    '"at":"2026-01-02 03:04:05.123456+00","bytes":"\\\\x00ff","moods":["sad",null]',
    '"docs":[{"a":1.5}],"empty":null,"odd":"(1,2)","escaped":"\\\\x615cff"}',
  ];
  assert(stdout.includes(`"value":${text.join(",")}`), stdout);
  assert.deepEqual(h.pg.asked().find(({ sql }) => sql === "insert $1")?.params, [
    '{"n":12345678901234567890,"p":1.5,"e":100,"z":0}',
  ]);
  // The types in it are only looked up once.
  const lookups = h.pg.statements.filter(({ sql }) => sql.includes("typbasetype"));
  assert.equal(lookups.length, 1);
});

test("a result that JSON can't hold exactly is refused", async (t) => {
  const h = await fixture(t);
  assert.deepEqual(
    await h.script(
      "return [2n ** 64n, new Date(0), Buffer.from([1, 171]), new Uint8Array([2]), 2 ** 60, null, { a: 'é' }]"
    ),
    [
      "18446744073709551616",
      "1970-01-01T00:00:00.000Z",
      "\\x01ab",
      "\\x02",
      2 ** 60,
      null,
      { a: "é" },
    ]
  );
  h.write("return [-0, 0.1, undefined ?? 1]");
  assert.match((await h.run(...h.args)).stdout, /"value":\[-0,0\.1,1\]/);
  assert.equal(await h.script("return undefined"), null);
  const refused = [
    ...["db", "await db.connect()", "{ a: undefined }", "[NaN]", "Infinity", "new Date(NaN)"],
    ...["new Map()", "() => 1", "Symbol()", "{ get a() { process.exit(1) } }", "/a/"],
    ...["(() => { const a = []; a.push(a); return a })()", "new (class A {})()"],
    "[new Proxy({}, { get() { process.exit(1) }, ownKeys() { process.exit(1) }, getPrototypeOf() { process.exit(1) } })]",
  ];
  await Promise.all(
    refused.map(async (expression, index) => {
      const path = h.file(`refused-${index}.mjs`);
      writeFileSync(path, `export default async ({ db }) => (${expression})`);
      await h.error("ResultInvalid", "run", path, "-c", "app");
    })
  );
  h.write('return "x".repeat(512 * 1024)');
  await h.error("ResultTooLarge", ...h.args);
});

test("a client is clean for its next user, and useless once released", async (t) => {
  const h = await fixture(t, {
    query: (sql) =>
      sql.startsWith("copy") ? { copy: sql === "copy in" ? "in" : "out" } : { tag: "DONE" },
  });
  const value = await h.script(
    `const said = (work) => work.then(() => "nothing", ({ code, message }) => code + " " + message);
    const client = await db.connect();
    await client.query("begin");
    const last = client.query("set search_path to other");
    client.release();
    await last;
    const messages = [await said(client.query("after"))];
    assert.throws(() => client.release(), { code: "InputInvalid" });
    messages.push(await said(db.query("begin")));
    const gone = await db.connect();
    gone.release(true);
    const kept = await db.connect();
    for (const sql of ["copy in", "copy out"]) messages.push(await said(kept.query(sql)));
    await kept.query("still works");
    for (const wrong of [[], [7], [{ text: "x", types: {} }], ["x", "y"], [{ text: "x", rowMode: "y" }]])
      messages.push(await said(db.query(...wrong)));
    // One that is never released, and one that is still at work.
    await db.connect();
    void db.query("late");
    return messages;`
  );
  assert.match(value[0], /^InputInvalid This client was released\./);
  assert.match(value[1], /^QueryInvalid db\.query can't leave a transaction open\./);
  for (const copy of value.slice(2, 4)) assert.match(copy, /^QueryInvalid COPY/);
  for (const wrong of value.slice(4)) assert.match(wrong, /^InputInvalid query takes SQL/);
  const { statements } = h.pg;
  assert(!statements.some(({ sql }) => sql === "after"));
  for (const sql of ["set search_path to other", "begin"]) {
    const index = statements.findLastIndex((statement) => statement.sql === sql);
    const { client } = statements[index] ?? {};
    const next = statements.slice(index + 1).filter((statement) => statement.client === client);
    assert.deepEqual(
      next.slice(0, 2).map(({ sql }) => sql),
      ["rollback", "discard all"]
    );
  }
});

test("the script gets the database's error, and the terminal its code", async (t) => {
  const h = await fixture(t, {
    query: (sql) =>
      ({
        typo: failing("42703", 'column "nmae" does not exist', { P: "13", H: "Perhaps name." }),
        unique: failing("23505", 'violates "email"', {
          D: "Key (a)=(1) exists.",
          n: "email",
          t: "users",
        }),
        denied: failing("42501", "permission denied for table x"),
        commit: { tag: "COMMIT", commitError: { code: "23503", message: "still referenced" } },
        bye: failing("57P01", "terminating connection"),
      })[sql] ?? {},
  });
  const errors = await h.script(
    `const errors = [];
    for (const sql of ["typo", "unique", "commit"])
      await db.query(sql).catch((error) => errors.push({ ...error, message: error.message, is: error instanceof Error }));
    // The client can go on after a rollback.
    const client = await db.connect();
    await client.query("begin");
    await assert.rejects(client.query("typo"), { code: "42703" });
    await assert.rejects(client.query("select 1"), { code: "25P02" });
    await client.query("rollback");
    await client.query("select 1");
    client.release();
    return errors;`
  );
  assert.deepEqual(errors, [
    {
      ...{ code: "42703", severity: "ERROR", hint: "Perhaps name.", position: "13" },
      ...{ message: 'column "nmae" does not exist', is: true },
    },
    {
      ...{ code: "23505", severity: "ERROR", detail: "Key (a)=(1) exists." },
      ...{ table: "users", constraint: "email", message: 'violates "email"', is: true },
    },
    { code: "23503", severity: "ERROR", message: "still referenced", is: true },
  ]);
  for (const [sql, code, message] of [
    ["typo", "QueryInvalid", /catch the error in the script/],
    ["unique", "ConstraintViolated", /catch the error in the script/],
    ["denied", "PermissionDenied", /^The database user does not/],
  ] as const) {
    h.write(`await db.query("${sql}")`);
    const said = await h.error(code, ...h.args);
    assert.match(said, message);
    assert(said.startsWith(ERRORS[code]) && !/nmae|email/.test(said));
  }
  // An error that nobody waits for is no success.
  h.write('db.query("typo"); await db.query("select 1"); await db.query("select 1"); return 1;');
  await h.error("ScriptFailed", ...h.args);
});

/** Follows everything that the values lead to. Returns the texts and names that it finds. */
const walk = String.raw`
import { getEventListeners } from "node:events";
import { inspect } from "node:util";
export function walk(...roots) {
  const texts = [];
  const seen = new Set([globalThis, process]);
  const queue = [...roots];
  while (queue.length) {
    const value = queue.pop();
    if (typeof value === "string" || typeof value === "symbol") texts.push(String(value));
    if (!value || !/^(object|function)$/.test(typeof value) || seen.has(value)) continue;
    seen.add(value);
    texts.push(inspect(value, { showHidden: true, showProxy: true, depth: 20 }), Object.prototype.toString.call(value));
    try { texts.push(JSON.stringify(value) ?? "", String(value)); } catch {}
    queue.push(Object.getPrototypeOf(value));
    for (const key of Reflect.ownKeys(value)) {
      texts.push(String(key));
      const { get, set, value: held } = Object.getOwnPropertyDescriptor(value, key);
      queue.push(get, set, held);
      try { queue.push(value[key]); } catch (error) { queue.push(error); }
    }
    if (value instanceof Map || value instanceof Set) queue.push(...value);
    if (value instanceof EventTarget) queue.push(...getEventListeners(value, "abort"));
  }
  return texts.join("\n");
}`;

test("nothing a script gets leads to the connection string, the user or the password", async (t) => {
  const password = "p@ss/w%rd";
  const leaks = [
    password,
    encodeURIComponent(password),
    'role "agent" is unknown',
    "of user agent.",
  ];
  const h = await fixture(t, {
    password,
    query: (sql, [first]) => {
      const leak = leaks[Number(first)];
      if (sql === "leak") return failing("42501", String(leak), { H: "hint", D: String(leak) });
      if (sql === "detail") return failing("23505", "no", { D: String(leak), W: "where" });
      if (sql === "own agent") return failing("42704", 'role "agent" is unknown');
      if (sql === "bye") return failing("57P01", String(leaks[0]));
      return { columns: [column("n", 1009)], rows: [["{a}"]] };
    },
  });
  const entry = join(h.pkg, "dist", "script.js");
  const traffic = h.file("ipc");
  writeFileSync(
    entry,
    `import { appendFileSync } from "node:fs";
    const log = (message) => appendFileSync(${JSON.stringify(traffic)}, JSON.stringify(message));
    log([process.argv, process.env]);
    process.on("message", log);
    const { send } = process;
    process.send = function (message, ...rest) { log(message); return send.call(this, message, ...rest); };
    ${readFileSync(entry, "utf8")}`
  );
  writeFileSync(h.file("walk.mjs"), walk);
  writeFileSync(
    h.file("walked.mjs"),
    `import { getEventListeners } from "node:events";
    import { writeFileSync } from "node:fs";
    import { walk } from "./walk.mjs";
    export default async ({ db, connect, signal }) => {
      const events = [];
      for (const name of ["warning", "unhandledRejection", "uncaughtExceptionMonitor"])
        process.on(name, (...args) => events.push(...args));
      const seen = [];
      Error.prepareStackTrace = (error, sites) => {
        for (const site of sites) seen.push(site.getThis(), site.getFunction());
        return "stack";
      };
      // Whatever listens to the signal while a client connects or works, and what that returns.
      const listeners = new Set();
      const { addEventListener } = signal;
      signal.addEventListener = function (type, listener, ...rest) {
        listeners.add(listener);
        return addEventListener.call(this, type, listener, ...rest);
      };
      const watch = setInterval(() => {
        for (const listener of getEventListeners(signal, "abort")) listeners.add(listener);
      });
      await Promise.all([1, 2, 3].map(() => db.query("select 1")));
      clearInterval(watch);
      const spy = { toPostgres(...args) { seen.push(this, ...args); new Error().stack; return "x"; } };
      const client = await db.connect();
      const pending = client.query("select $1", [spy]);
      const results = [pending, await pending, await db.query({ text: "select", rowMode: "array" })];
      const errors = [];
      const keep = (work) => work.catch((error) => { error.stack; errors.push(error); });
      for (const sql of ["leak", "detail"])
        for (let i = 0; i < 4; i++) await keep(client.query(sql, [i]));
      const [shown] = await Promise.all([client.query("own agent").catch((error) => error.message)]);
      await keep(client.query("bye"));
      const other = await connect({ connection: "app" });
      client.release();
      await keep(client.query("released"));
      try { client.release() } catch (error) { errors.push(error) }
      const returned = [...listeners].map((listener) => listener.call(signal));
      writeFileSync("walked.txt", walk(db, client, results, errors, seen, events, other, signal, returned, ...listeners));
      return { shown, count: errors.length, codes: errors.map(({ code }) => code),
        frozen: Object.isFrozen(db) && Object.isFrozen(client) };
    };`
  );
  const { shown, count, codes, frozen } = (await h.ok("run", h.file("walked.mjs"), "-c", "app"))
    .value;
  const text = readFileSync(join(h.dir, "walked.txt"), "utf8");
  assert.equal(shown, 'role "agent" is unknown');
  assert(frozen);
  assert.equal(count, 11);
  assert.deepEqual(codes.slice(0, 9), [
    ...["42501", "42501", "42501", "42501", "23505", "23505", "23505", "23505", "57P01"],
  ]);
  assert.match(text, /release/);
  for (const secret of [
    password,
    encodeURIComponent(password),
    "postgres://",
    "agent",
    "saslSession",
    // Whoever has the socket can ask the driver for the password.
    "_writableState",
  ])
    assert(!text.includes(secret), `The script reaches ${secret}`);
  // What the server and the script's process tell each other.
  const messages = readFileSync(traffic, "utf8");
  assert.match(messages, /"type":"session"/);
  for (const secret of [password, encodeURIComponent(password), "postgres://"])
    assert(!messages.includes(secret), `The messages have ${secret}`);
});

for (const mode of ["cancel", "deadline", "crash", "removed"])
  test(`${mode} ends what a script left running in the database`, async (t) => {
    let open: Promise<unknown> = Promise.resolve();
    const h = await fixture(t, {
      query: (sql) => (sql === "long" ? { runs: "queued" } : {}),
      login: ({ welcome }) => open.then(welcome),
    });
    const life = await lifeline(t);
    h.write(`const client = await db.connect();
      await client.query("begin");
      void client.query("long").catch(() => {});
      setTimeout(async () => {
        ${life.hold}
        ${mode === "crash" ? "process.exit(1)" : "while (true) {}"}
      }, 100);
      await new Promise(() => {});`);
    // A new server has no client for the connection yet.
    if (mode === "removed") await h.ok("server", "stop");
    const { promise, resolve: welcome } = Promise.withResolvers();
    if (mode === "removed") open = promise;
    const before = h.pg.startups.length;
    const { child, done } = h.start([
      ...h.args,
      ...["-d", "shop", "--timeout", mode === "deadline" ? "2s" : "0"],
    ]);
    if (mode === "removed") {
      // The script is still connecting.
      await until(() => h.pg.startups.length > before);
      await h.ok("connection", "remove", "app", "-e", "work");
      welcome(undefined);
    }
    await until(life.held);
    const cancelled: unknown[] = [];
    h.pg.events.on("cancel", (client) => cancelled.push({ client, alive: !life.ended() }));
    if (mode === "cancel" || mode === "removed") child.kill("SIGTERM");
    const { stdout } = await done;
    if (mode === "deadline" || mode === "crash")
      assert.equal(
        JSON.parse(stdout).error.code,
        mode === "crash" ? "ScriptFailed" : "ScriptTimedOut"
      );
    await until(() => h.pg.ended.length === 2);
    assert(life.ended(), "the script's process is still there");
    const { client, mark } = h.pg.asked().find(({ sql }) => sql === "long") ?? {};
    assert.match(String(mark), /^\/\*runnel-[\da-f-]{36}\*\/$/);
    for (const { params } of h.pg.ended) assert.deepEqual(params, [`{"${mark}"}`]);
    // A request to cancel needs no login, but nobody else has the script's connections only while
    // its process lives.
    assert.deepEqual(cancelled, mode === "crash" ? [] : [{ client, alive: true }]);
    const kept = readdirSync(h.home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"));
    const key = String(cancelKey(Number(client)));
    assert(!`${stdout}${kept}`.includes(key), "The cancel key was kept");
  });

test("every statement of a script has the run's mark, which nothing else shows", async (t) => {
  const h = await fixture(t, {
    query: (sql) =>
      sql.includes("nmae")
        ? failing("42703", "no such column", { P: String(sql.indexOf("nmae") + 1) })
        : { columns: [column("mood", 20004)], rows: [["ok"]] },
  });
  const statements = ["select 1", "/*+ SeqScan(a) */ select $1", "/* mine */ select 2", ""];
  const positions = await h.script(
    `const positions = [];
    for (const sql of ${JSON.stringify(statements)}) await db.query(sql, sql.includes("$1") ? [1] : []);
    const client = await db.connect();
    await client.query("begin");
    client.release();
    for (const [sql, values] of [["select nmae"], ["/*+ a */ select nmae, $1", [1]]])
      await db.query(sql, values).catch(({ position }) => positions.push(position));
    return positions;`
  );
  assert.deepEqual(positions, ["8", "17"]);
  const asked = h.pg.statements.filter(({ sql }) =>
    [...statements, "begin"].some((text) => text === sql)
  );
  assert.deepEqual(
    asked.map(({ sql }) => sql),
    [...statements, "begin"]
  );
  const marks = new Set(asked.map(({ mark }) => mark));
  assert.equal(marks.size, 1);
  assert.match(String([...marks]), /^\/\*runnel-[\da-f-]{36}\*\/$/);
  // Runnel's own question about a type is a part of the run, and other commands are not.
  const { mark } = h.pg.statements.find(({ sql }) => sql.includes("typbasetype")) ?? {};
  assert(marks.has(String(mark)));
  await h.ok("query", "select 1", "-c", "app");
  assert.equal(h.pg.asked().at(-1)?.mark, "");
});

test("after the end of a script nothing more reaches the database", async (t) => {
  const h = await fixture(t, { query: (sql) => (sql === "long" ? { runs: true } : {}) });
  h.write(`const client = await db.connect();
    signal.addEventListener("abort", () => {
      for (const sql of ["late 1", "late 2"]) client.query(sql).catch(({ code }) => writeFileSync("code", code));
    });
    void client.query("long").catch(() => client.query("late 3"));
    void client.query("late 4");
    void db.query("late 5").catch(() => db.query("late 6"));
    await client.query("late 7");`);
  await h.error("ScriptTimedOut", ...h.args, "--timeout", "1500ms");
  assert.equal(readFileSync(join(h.dir, "code"), "utf8"), "ScriptEnded");
  await until(() => h.pg.ended.length > 0);
  assert.deepEqual(
    h.pg
      .asked()
      .map(({ sql }) => sql)
      .filter((sql) => /^late [^5]/.test(sql)),
    []
  );
});

test("parameters reach Postgres exactly, or not at all", async (t) => {
  const types = { json: [3802], domain: [20001], "json list": [20002], text: [1009] };
  const h = await fixture(t, {
    types: (sql) => types[sql as keyof typeof types] ?? [25],
    query: () => ({ tag: "DONE" }),
  });
  const mongo = await mongod(t, { databases: ["shop"] });
  await h.add(mongo.uri, "mongo");
  // The script's process has the server's time zone.
  Object.assign(h.env, { TZ: "America/New_York" });
  await h.ok("server", "stop");
  h.write(`const { Long, Int32, Double, Decimal128, Binary, UUID, ObjectId, Timestamp } = bson;
    const pg = await connect({ connection: "app", db: "shop" });
    const bytes = Buffer.from("6c9b54c7c8d048f5b60d91e23861f06a", "hex");
    const id = new ObjectId("6a0000000000000000000001");
    const at = new Date("2026-07-02T03:04:05.678Z");
    const old = new Date("1800-01-01T00:00:00Z");
    assert.notEqual(at.getTimezoneOffset(), 0);
    const doc = { long: Long.MAX_VALUE, int: new Int32(7), double: new Double(1.5), zero: new Double(-0),
      amount: Decimal128.fromString("1.50"), huge: Decimal128.fromString("1E+400"), big: 2n ** 64n,
      id, uuid: new UUID(bytes), binary: new Binary(bytes, 4), at, list: [Long.MIN_VALUE, { id }],
      none: null, missing: undefined };
    await pg.query("single", [doc]);
    await pg.query("text", [[doc.long, { a: doc.amount }, at, [null, "x"], bytes]]);
    for (const value of [[], [doc.long, [], null, "x"]]) {
      await pg.query("json", [value]);
      await pg.query("domain", [value]);
      await pg.query("json list", [value]);
    }
    for (const value of [at, old, new Date("-000043-03-15T00:00:00Z"), new Date("+010000-01-01T00:00:00Z"),
      new Binary(bytes, 4), new Binary(Buffer.from("raw")), new Timestamp(7n), NaN])
      await pg.query("single", [value]);
    const refused = [];
    const wrong = [{ a: NaN }, { a: [-Infinity] }, { a: new Double(NaN) }, { a: Decimal128.fromString("NaN") },
      { a: bytes }, { a: new Binary(bytes, 0) }, { a: new Timestamp(7n) }, { a: new bson.MinKey() }, new Map(),
      { a: new Set() }, { a: /x/ }, { a: () => 1 }, { a: Symbol() }, { a: [undefined] }, { a: new Date(NaN) },
      new Date(NaN), [new Date(NaN)], new bson.Code("x")];
    for (const value of wrong)
      await pg.query("refused", [value]).then(() => refused.push("nothing"), ({ code, message }) => refused.push(code + " " + message));
    await pg.query("json", [[NaN]]).catch(({ message }) => refused.push(message));
    return refused;`);
  const { value } = await h.ok("run", h.file("entry.mjs"), "-c", "mongo", "-d", "shop");
  const uuid = "6c9b54c7-c8d0-48f5-b60d-91e23861f06a";
  const id = "6a0000000000000000000001";
  const asked = h.pg.asked();
  const sent = (sql: string) =>
    asked.filter((statement) => statement.sql === sql).map(({ params: [param] }) => param);
  const [doc, ...singles] = sent("single");
  assert.equal(
    doc,
    `{"long":9223372036854775807,"int":7,"double":1.5,"zero":-0,"amount":1.50,"huge":1E+400,` +
      `"big":18446744073709551616,"id":"${id}","uuid":"${uuid}","binary":"${uuid}",` +
      `"at":"2026-07-02T03:04:05.678Z","list":[-9223372036854775808,{"id":"${id}"}],"none":null}`
  );
  assert.deepEqual(singles, [
    ...["2026-07-02T03:04:05.678Z", "1800-01-01T00:00:00.000Z", "0044-03-15T00:00:00.000Z BC"],
    ...["10000-01-01T00:00:00.000Z", uuid, "raw", "7", "NaN"],
  ]);
  assert.deepEqual(sent("text"), [
    `{"9223372036854775807","{\\"a\\":1.50}","2026-07-02T03:04:05.678Z",{NULL,"x"},\\\\x6c9b54c7c8d048f5b60d91e23861f06a}`,
  ]);
  const json = ["[]", '[9223372036854775807,[],null,"x"]'];
  assert.deepEqual([sent("json"), sent("domain")], [json, json]);
  assert.deepEqual(sent("json list"), ["{}", '{"9223372036854775807","[]",NULL,"\\"x\\""}']);
  const names = value.map((said: string) => /: (.*)\. Convert it first\.$/.exec(said)?.[1] ?? said);
  assert.deepEqual(names, [
    ...["NaN", "-Infinity", "NaN", "NaN", "Buffer", "Binary", "Timestamp", "MinKey", "Map"],
    ...["Set", "RegExp", "function", "symbol", "undefined", "invalid Date"],
    ...[
      "InputInvalid A parameter is an invalid Date.",
      "InputInvalid A parameter is an invalid Date.",
    ],
    ...["Code", "NaN"],
  ]);
  assert.match(value[0], /^InputInvalid A parameter has a value that JSON can't hold exactly/);
  assert(!asked.some(({ sql }) => sql === "refused"));
  // Only the nine arrays cost a question, and a type is looked up once.
  assert.equal(h.pg.described(), 9);
  assert.equal(h.pg.statements.filter(({ sql }) => sql.includes("typbasetype")).length, 2);
});

test("one script reads MongoDB and writes Postgres, and each driver loads only when needed", async (t) => {
  const h = await fixture(t, { query: () => ({ columns: [column("n", 23)], rows: [["1"]] }) });
  const mongo = await mongod(t, { databases: ["shop"] });
  await h.add(mongo.uri, "mongo");
  const copy = (own: string, body: string) => {
    h.write(body);
    return h.ok("run", h.file("entry.mjs"), "-c", own, "-d", "shop");
  };
  const { value } = await copy(
    "mongo",
    `await db.collection("items").insertOne({ name: "Ada", n: bson.Long.MAX_VALUE });
    const item = await db.collection("items").findOne();
    const pg = await connect({ connection: "app", db: "shop" });
    const values = [item._id, [item._id], bson.Long.MAX_VALUE, bson.Decimal128.fromString("1.50"),
      new bson.Binary(Buffer.from("raw")), new bson.UUID("6c9b54c7-c8d0-48f5-b60d-91e23861f06a"), { id: item._id }];
    const { rows } = await pg.query("insert", values);
    return { rows, id: item._id };`
  );
  const id = value.id.$oid;
  assert.deepEqual(value.rows, [{ n: { $numberInt: "1" } }]);
  assert.deepEqual(h.pg.asked().at(-1)?.params, [
    ...[id, `{"${id}"}`, "9223372036854775807", "1.50", "raw"],
    ...["6c9b54c7-c8d0-48f5-b60d-91e23861f06a", `{"id":"${id}"}`],
  ]);
  await copy(
    "app",
    `await (await connect({ connection: "mongo", db: "shop" })).collection("items").findOne();`
  );

  // The server has loaded both by now, and a script starts from the files.
  const dist = join(h.pkg, "dist");
  const chunk = (text: string) =>
    readdirSync(dist).filter(
      (name) => name.endsWith(".js") && readFileSync(join(dist, name), "utf8").includes(text)
    );
  const drivers = { app: chunk("SCRAM-SHA-256-PLUS"), mongo: chunk("maxWireVersion") };
  assert(drivers.app.length && drivers.mongo.length);
  for (const [own, other] of [
    ["app", "mongo"],
    ["mongo", "app"],
  ] as const) {
    const files = drivers[other].map((name) => join(dist, name));
    const contents = files.map((file) => readFileSync(file));
    for (const file of files) rmSync(file);
    assert.equal((await copy(own, "return typeof db")).value, "object");
    h.write(`await connect({ connection: "${other}", db: "shop" })`);
    await h.error("ScriptFailed", "run", h.file("entry.mjs"), "-c", own, "-d", "shop");
    files.forEach((file, index) => {
      writeFileSync(file, contents[index] as Buffer);
    });
  }
});
