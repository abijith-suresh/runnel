import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { BSON } from "mongodb";
import { Client, Pool } from "pg";
import { harness, until } from "../apps/cli/test/harness.mts";
import { mongodb } from "./mongodb-server.mjs";
import { servers } from "./postgres-servers.mjs";

const shared = `
  create schema "Order Stuff";
  create type mood as enum ('sad', 'ok');
  create table customers (id int8 primary key, email text not null unique, mood mood default 'ok');
  create table "Order Stuff"."Order Items" (
    id int4 primary key, customer_id int8 references customers (id), "Unit ""Price" numeric(10, 2) default 0,
    constraint "Not Free" check ("Unit ""Price" >= 0)
  );
  create table docs (doc jsonb, tags text[], moods mood[]);
  create index by_price on "Order Stuff"."Order Items" ("Unit ""Price") where id > 0;
  create table "select" ("from" int4);
  create view moods as select id, mood from customers;
  insert into customers values (1, 'one@example.test'), (2, 'two@example.test');
  grant usage on schema "Order Stuff" to reader;
  grant select on customers, "Order Stuff"."Order Items", "select", moods, docs to reader;
`;
const postgres = `${shared}
  create table "über.""table" (id int4);
  create schema "customers";
  create table customers.customers (id int4);
  create table secret (id int4);
  create domain "Positive" as int4 check (value > 0);
  create table numbers (id int4 generated always as identity primary key, n "Positive", twice int4 generated always as (n * 2) stored);
  create table marks (name text);
  create table stored (value text);
  create domain document as jsonb;
  create table wrapped (doc document, docs document[], list jsonb[]);
  create table cancelled (tag text);
  do $$ begin
    execute 'create type wide as enum ('
      || (select string_agg(quote_literal(n || repeat('x', 50)), ',') from generate_series(1, 3000) as n) || ')';
    execute 'create table wide_columns ('
      || (select string_agg('c' || n || ' wide', ',') from generate_series(1, 12) as n) || ')';
  end $$;
  grant select on "über.""table", numbers to reader;
  grant usage on schema customers to reader;
  grant select on customers.customers to reader;
`;

const files = mkdtempSync(join(tmpdir(), "runnel-postgres-"));
let pg;
const watchers = {};
test.before(async () => {
  pg = await servers(files, { postgres, old: shared, cockroach: shared });
});
test.after(async () => {
  await Promise.all(Object.values(watchers).map((pool) => pool.end()));
  rmSync(files, { recursive: true, force: true });
});

/** A server of Runnel's own, whose every reply is searched for the password. */
async function setup(t) {
  // Before the harness removes them.
  t.after(() => {
    for (const name of ["catalog.json", "history.jsonl"])
      if (existsSync(h.file(name))) check(readFileSync(h.file(name), "utf8"));
  });
  const h = harness(t);
  // Nobody's own ~/.postgresql may take part.
  h.env.HOME = h.dir;
  const { api } = await h.pair();
  const check = (text) => {
    for (const secret of [pg.password, "postgres://", "postgresql://"])
      assert(!text.includes(secret), "Credential leaked");
  };
  const uri = (user, server, rest = "/shop", host = "127.0.0.1") =>
    `postgresql://${user}:${pg.password}@${host}:${pg.ports[server]}${rest}`;
  async function add(connection, uri) {
    const reply = await api("connection add", { env: "work", connection, uri });
    check(JSON.stringify(reply));
    return reply;
  }
  async function cli(...args) {
    const { code, stdout, stderr } = await h.run(...args);
    check(stdout + stderr);
    assert.equal(stderr, "");
    const reply = JSON.parse(stdout);
    assert.equal(code, reply.ok ? 0 : 1);
    return reply;
  }
  const on = (connection) => ({
    ok: async (...args) => {
      const reply = await cli(...args, "-c", connection, "-d", "shop");
      assert(reply.ok, JSON.stringify(reply));
      return reply.data;
    },
    error: async (...args) => (await cli(...args, "-c", connection, "-d", "shop")).error,
  });
  return { ...h, uri, add, cli, on, check };
}

const VALUES = `select 9007199254740993::int8 as big, 1.50::numeric as amount, 'NaN'::numeric as nan,
  'Infinity'::float8 as inf, 1.5::float8 as half, 7::int4 as small, true as yes, null::text as nothing,
  '2026-01-02 03:04:05.123456+05:30'::timestamptz as moment, '2026-01-02'::date as day,
  '{"n":12345678901234567890.10}'::jsonb as doc, '\\x00ff'::bytea as bytes,
  array[1, null]::int4[] as ints, array[9007199254740993]::int8[] as bigs, array['a, b', null, 'null'] as texts,
  'sad'::mood as mood`;

/** What an agent does on a database it doesn't know. The same on every one. */
async function explore({ on, run, file, check }) {
  const reader = on("reader");
  const { tables } = await reader.ok("tables");
  for (const expected of [
    { name: `"Order Stuff"."Order Items"`, type: "table" },
    { name: "customers", type: "table" },
    { name: "moods", type: "view" },
    { name: `"select"`, type: "table" },
  ])
    assert(
      tables.some((table) => isDeepStrictEqual(table, expected)),
      JSON.stringify(tables)
    );
  for (const { name } of tables) {
    const { table, columns } = await reader.ok("describe", name);
    assert.equal(table, name);
    const list = columns.map((column) => column.name).join(", ");
    const found = await reader.ok("query", `select ${list} from ${name}`);
    assert.deepEqual(
      found.columns.map(({ type }) => type),
      columns.map(({ type }) => type)
    );
  }
  const items = await reader.ok("describe", `"Order Stuff"."Order Items"`);
  assert.deepEqual(items.primaryKey, ["id"]);
  assert.deepEqual(
    items.columns.map(({ name, type, nullable }) => [name, type, nullable]),
    [
      ["id", "integer", false],
      ["customer_id", "bigint", true],
      [`"Unit ""Price"`, "numeric(10,2)", true],
    ]
  );
  const [{ columns, references }] = items.foreignKeys;
  assert.deepEqual(
    [columns, references],
    [["customer_id"], { table: "customers", columns: ["id"] }]
  );
  const [index] = items.indexes;
  assert.deepEqual(
    [index.name, index.columns, index.unique, index.where],
    ["by_price", [`"Unit ""Price"`], false, "id > 0"]
  );
  const [notFree] = items.checks;
  assert.equal(notFree.name, `"Not Free"`);
  assert.match(notFree.definition, /^CHECK .*"Unit ""Price" >= 0/);
  const customers = await reader.ok("describe", "customers");
  assert.deepEqual(
    customers.columns.map(({ values }) => values),
    [undefined, undefined, ["sad", "ok"]]
  );
  const view = await reader.ok("describe", "moods");
  assert.equal(view.type, "view");
  assert.deepEqual(
    view.columns.map(({ name }) => name),
    ["id", "mood"]
  );
  for (const name of ["custmers", "a.b.c.d", `"`, "nowhere.customers", "a b"])
    assert.equal((await reader.error("describe", name)).code, "TableNotFound", name);

  const one = await reader.ok(
    "query",
    "select email, mood from customers where id = $1",
    "--params",
    "[1]"
  );
  assert.deepEqual(one.rows, [["one@example.test", "ok"]]);
  const listed = "select id from customers where id = any($1) order by id";
  assert.deepEqual((await reader.ok("query", listed, "--params", "[[2, 1, 7]]")).rows, [
    ["1"],
    ["2"],
  ]);
  const nulls = await reader.ok(
    "query",
    `select 'null'::jsonb as a, '"null"'::jsonb as b, null as c`
  );
  assert.deepEqual(nulls.rows, [[null, "null", null]]);
  const { stdout } = await run("query", VALUES, "-c", "reader", "-d", "shop");
  const exact = `["9007199254740993","1.50","NaN","Infinity",1.5,7,true,null,"2026-01-01 21:34:05.123456+00","2026-01-02",{"n":12345678901234567890.10},"\\\\x00ff",[1,null],["9007199254740993"],["a, b",null,"null"],"sad"]`;
  assert(stdout.includes(`"rows":[${exact}]`), stdout);
  await reader.ok("query", VALUES, "--output", file("values.json"));
  const saved = readFileSync(file("values.json"), "utf8");
  assert(
    saved.startsWith(`[{"big":"9007199254740993","amount":"1.50",`) &&
      saved.includes(`"doc":{"n":12345678901234567890.10}`)
  );

  const insert = "insert into customers (id, email) values (3, 'three@example.test')";
  assert.equal((await reader.error("query", insert)).code, "PermissionDenied");
  const count = async () =>
    Number((await reader.ok("query", "select count(*) from customers")).rows[0][0]);
  assert.equal(await count(), 2);
  const two = await on("owner").error("query", `${insert}; delete from customers`);
  assert.equal(two.code, "QueryInvalid");
  assert.equal(await count(), 2);

  const arrays = ["--params", `[[], ["a,b", null], ["ok"]]`];
  const written = "insert into docs values ($1, $2, $3)";
  assert.equal((await on("owner").ok("query", written, ...arrays)).affected, 1);
  const second = await on("owner").error("query", `${written}; delete from docs`, ...arrays);
  assert.equal(second.code, "QueryInvalid");
  assert.deepEqual(
    (await reader.ok("query", "select doc, jsonb_typeof(doc), tags, moods from docs")).rows,
    [[[], "array", ["a,b", null], ["ok"]]]
  );

  const many = `insert into customers (id, email) select n, 'e' || n::text from generate_series(10, 509) as n returning id`;
  const returned = await on("owner").ok("query", many, "--limit", "3");
  assert.deepEqual([returned.rows, returned.truncated], [[["10"], ["11"], ["12"]], "rows"]);
  assert.equal(await count(), 502);
  const { affected } = await on("owner").ok("query", "delete from customers where id >= 10");
  assert.equal(affected, 500);
  const again = await on("owner").error("query", "insert into customers values (1, 'x')");
  assert.equal(again.code, "ConstraintViolated");

  const typo = await reader.error("query", "select id,\n  emial from customers");
  assert.equal(typo.code, "QueryInvalid");
  assert.match(typo.message, /column "emial" does not exist/);
  const { stdout: hidden } = await run(
    "query",
    `select "${pg.password}" from customers`,
    "-c",
    "reader",
    "-d",
    "shop"
  );
  check(hidden);
  assert.match(hidden, /"The database rejected the query or pipeline\./);
  return typo.message;
}

/** Counts statements the database is running now, seen from beside it. */
async function active(text, through = "plain") {
  const server = through.endsWith("bouncer") ? "plain" : through;
  const watcher =
    server === "cockroach"
      ? { user: "owner", database: "shop" }
      : { user: "postgres", database: "postgres" };
  watchers[server] ??= new Pool({
    ...watcher,
    host: "127.0.0.1",
    port: pg.ports[server],
    password: pg.password,
  });
  const { rows } = await watchers[server].query(
    server === "cockroach"
      ? "select from [show cluster statements] where strpos(lower(query), $1) > 0 and query not like '%cluster%'"
      : "select from pg_stat_activity where state = 'active' and strpos(query, $1) > 0 and pid <> pg_backend_pid()",
    [text]
  );
  return rows.length;
}

/**
 * Puts a slow network in front of a server. What the server says about a statement's one parameter
 * waits for the next connection, which is the one with a request to cancel, and arrives after it.
 */
async function distant(t, port) {
  const described = Buffer.from("t\0\0\0\n\0\x01");
  let release = () => {};
  const proxy = createServer((near) => {
    release();
    const far = connect(port, "127.0.0.1");
    for (const [from, to] of [
      [near, far],
      [far, near],
    ]) {
      let sent = Promise.resolve();
      from.on("error", () => {});
      from.on("close", () => setTimeout(() => to.destroy(), 100));
      from.on("data", (chunk) => {
        let wait = delay(100);
        if (from === far && chunk.includes(described)) {
          wait = new Promise((resolve) => {
            release = () => setTimeout(resolve, 200);
          });
          proxy.emit("waiting");
        }
        sent = Promise.all([sent, wait]).then(() => to.destroyed || to.write(chunk));
      });
    }
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => proxy.close());
  return proxy;
}

async function interrupted(h, started, ...args) {
  const { child, done } = h.start(args, "");
  await started();
  child.kill("SIGINT");
  const { code, stdout, stderr } = await done;
  h.check(stdout + stderr);
  assert.equal(code, 130);
}

/** The arguments to run a script on "owner". */
function script(h, name, body, ...more) {
  writeFileSync(
    h.file(name),
    `import { writeFileSync } from "node:fs";
    export default async ({ db, connect, args, bson }) => { ${body} }`
  );
  return ["run", h.file(name), "-c", "owner", "-d", "shop", ...more];
}

const endings = ["blocked", "crashed", "late", "renamed", "midway"];
/** How a script leaves something running. "full" also leaves its user no connection to log in with. */
const ENDINGS = {
  plain: [...endings, "full"],
  tls: ["full"],
  bouncer: [...endings, "full"],
  old_bouncer: [...endings, "full"],
  // It has no limit for a user's connections.
  cockroach: endings,
};

test("Postgres, PgBouncer and CockroachDB", { concurrency: true }, async (t) => {
  await Promise.all([
    t.test("explore and query Postgres", async (t) => {
      const h = await setup(t);
      const owner = await h.add("owner", h.uri("owner", "plain"));
      assert.deepEqual(owner.data.databases, ["postgres", "shop"]);
      // Without a database in it, and "shop" is the only choice next to "postgres".
      assert((await h.add("reader", h.uri("reader", "plain", ""))).ok);
      assert.equal((await h.cli("tables", "-c", "reader")).data.db, "shop");
      const message = await explore(h);
      assert.match(message, /\(line 2, column 3: emial from customers\)/);

      const { ok } = h.on("owner");
      const names = (await h.on("reader").ok("tables")).tables.map(({ name }) => name);
      assert(names.includes(`"über.""table"`) && names.includes("customers.customers"));
      assert(!names.includes("secret"));
      const numbers = await ok("describe", "numbers");
      assert.deepEqual(
        numbers.columns.map((column) => column.default),
        ["generated always as identity", null, "generated always as (((n)::integer * 2))"]
      );
      const inserted = await ok("query", "insert into numbers (n) values (4) returning n, twice");
      assert.deepEqual(inserted.columns[0], { name: "n", type: `"Positive"` });
      assert.deepEqual(inserted.rows, [[4, 8]]);
    }),

    t.test("explore and query Postgres 11", async (t) => {
      const h = await setup(t);
      for (const user of ["owner", "reader"]) assert((await h.add(user, h.uri(user, "old"))).ok);
      await explore(h);
    }),

    t.test("arrays for JSON behind a domain and for an array of JSON", async (t) => {
      const h = await setup(t);
      await h.add("owner", h.uri("owner", "plain"));
      const { ok } = h.on("owner");
      const nested = `[[1, "a"], {"b": []}, null]`;
      const params = `[${nested}, ${nested}, ${nested}]`;
      await ok("query", "insert into wrapped values ($1, $2, $3)", "--params", params);
      const { rows } = await ok(
        "query",
        "select *, array_length(docs, 1), array_length(list, 1), docs[3] is null from wrapped"
      );
      const value = JSON.parse(nested);
      assert.deepEqual(rows, [[value, value, value, 3, 3, true]]);
    }),

    t.test("results that are too much", async (t) => {
      const h = await setup(t);
      await h.add("owner", h.uri("owner", "plain"));
      const { ok, error } = h.on("owner");
      const kept = "insert into stored values ($1) returning";
      for (const [value, returned, code] of [
        ["long", "repeat(value, 5000000)", "ResultTooLarge"],
        ["deep", "(repeat('[', 5000) || repeat(']', 5000))::json", "ResultInvalid"],
      ]) {
        const refused = await error("query", `${kept} ${returned}`, "--params", `["${value}"]`);
        assert.equal(refused.code, code);
        assert.match(refused.message, /A write may already have happened\.$/);
      }
      const { rows } = await ok("query", "select value from stored order by value");
      assert.deepEqual(rows, [["deep"], ["long"]]);

      const wide = await error("describe", "wide_columns");
      assert.deepEqual(wide, {
        code: "ResultTooLarge",
        message: "The result is larger than 512 KiB. Return less data.",
      });

      const large = "select jsonb_agg(n) from generate_series(1, 1500000) as n";
      const cut = await ok("query", large);
      assert.deepEqual([cut.rows, cut.truncated], [[], "bytes"]);
      const notices =
        "do $$ begin for i in 1..2000 loop raise notice '%', repeat('x', 10000); end loop; end $$";
      const done = await ok("query", notices);
      assert(!("affected" in done));
      assert(!("affected" in (await ok("query", "select from customers"))));
    }),

    t.test("a client starts clean for every query", async (t) => {
      const h = await setup(t);
      await h.add("owner", h.uri("owner", "plain"));
      const { ok, error } = h.on("owner");
      await ok("query", "set datestyle to 'German'");
      await ok("query", "create temporary table leftover (id int)");
      await ok("query", "select pg_advisory_lock(7)");
      assert.match((await error("query", "begin")).message, /can't leave a transaction open/);
      const { rows } = await ok(
        "query",
        "select '2026-01-02'::date, to_regclass('leftover')::text, (select count(*) from pg_locks where locktype = 'advisory')"
      );
      assert.deepEqual(rows, [["2026-01-02", null, "0"]]);
      for (const copy of ["copy customers to stdout", "copy customers from stdin"])
        assert.match((await error("query", copy)).message, /COPY/);
    }),

    t.test("users who can't open every database", async (t) => {
      const h = await setup(t);
      assert.equal(
        (await h.add("a", h.uri("owner", "plain", "/locked"))).error.code,
        "DatabaseNotFound"
      );
      assert.equal(
        (await h.add("a", h.uri("owner", "plain", "/nowhere"))).error.code,
        "DatabaseNotFound"
      );
      assert.deepEqual((await h.add("a", h.uri("outsider", "plain", ""))).data.databases, [
        "postgres",
      ]);
      assert.equal((await h.cli("tables", "-c", "a")).data.db, "postgres");
      const wrong = h.uri("owner", "plain").replace(pg.password, "wrong");
      assert.equal((await h.add("b", wrong)).error.code, "AuthenticationFailed");
      for (const server of ["plain", "cockroach"]) {
        const options = h.uri("owner", server, "/shop?options=-c%20nosuch%3D1");
        const { ok, error } = await h.add(`options-${server}`, options);
        // CockroachDB takes any.
        if (server === "cockroach") assert(ok, JSON.stringify(error));
        else assert.match(error.message, /refuses the options/);
      }
    }),

    ...["plain", "bouncer", "old_bouncer", "cockroach"].map((server) =>
      t.test(`Ctrl+C and the time limit end a statement on ${server}`, async (t) => {
        const h = await setup(t);
        await h.add("owner", h.uri("owner", server));
        const mark = `sleep ${server}`;
        const running = () => active(mark, server);
        const sleep = (seconds) => `select pg_sleep(${seconds}), '${mark}'`;
        await interrupted(
          h,
          () => until(async () => (await running()) === 1),
          "query",
          sleep(60),
          "-c",
          "owner",
          "-d",
          "shop"
        );
        await until(async () => (await running()) === 0);

        const started = Date.now();
        const { code } = await h.on("owner").error("query", sleep(60));
        assert.equal(code, "DatabaseTimedOut");
        assert(Date.now() - started < 18000);
        await until(async () => (await running()) === 0);
        const { entries } = (await h.cli("history")).data;
        assert(
          ["Cancelled", "DatabaseTimedOut"].every((code) =>
            entries.some(({ error }) => error === code)
          )
        );
      })
    ),

    ...["plain", "old", "bouncer", "old_bouncer", "cockroach"].map((server) =>
      t.test(`a script's transactions and values on ${server}`, async (t) => {
        const h = await setup(t);
        const pooled = server.endsWith("bouncer");
        const target = pooled ? "scripts" : "shop";
        await h.add("owner", h.uri("owner", server, `/${target}`));
        const table = `kept_${server}`;
        const run = async (name, body) => {
          const { ok, data, error } = await h.cli(...script(h, name, body).with(5, target));
          assert(ok, JSON.stringify(error));
          return data.value;
        };
        const value = await run(
          "transactions.mjs",
          `await db.query("create table ${table} (id int8 primary key, doc jsonb, data bytea, at timestamptz)");
          const client = await db.connect();
          const insert = "insert into ${table} values ($1, $2, $3, $4)";
          const at = new Date("2026-01-02T03:04:05.678Z");
          try {
            await client.query("begin");
            await client.query(insert, [9007199254740993n, { n: [1.5] }, Buffer.from([0, 255]), at]);
            await client.query("commit");
            await client.query("begin");
            await client.query(insert, [2, null, null, null]);
            const inside = (await client.query("select count(*)::int4 as n from ${table}")).rows[0].n;
            await client.query("rollback");
            await client.query("begin");
            await client.query(insert, [3, null, null, null]);
            const failed = await client.query(insert, [3, null, null, null]).catch((error) => error);
            const aborted = await client.query("select 1").catch((error) => error);
            await client.query("rollback");
            const { rows } = await db.query("select * from ${table}");
            const { rows: moods } = await db.query("select array['sad'::mood, null] as moods, array['a'] as texts");
            const typo = await db.query("select id, nmae from ${table}").catch((error) => error);
            await db.query(insert, [4, null, null, null]);
            // PgBouncer itself lets a setting reach its other clients.
            ${pooled ? "" : 'await client.query("set search_path to pg_catalog");'}
            await client.query("begin");
            await client.query(insert.replace("${table}", "public.${table}"), [5, null, null, null]);
            client.release();
            const { rows: ids } = await db.query("select id from ${table} order by id");
            return { inside, rows, moods, codes: [failed, aborted, typo].map(({ code }) => code), message: typo.message, ids };
          } catch (error) {
            return error.message;
          }`
        );
        assert.deepEqual(value, {
          inside: 2,
          rows: [
            {
              id: "9007199254740993",
              doc: { n: [1.5] },
              data: "\\x00ff",
              at: value.rows?.[0].at,
            },
          ],
          moods: [{ moods: ["sad", null], texts: ["a"] }],
          codes: ["23505", "25P02", "42703"],
          message: 'column "nmae" does not exist',
          ids: [{ id: "4" }, { id: "9007199254740993" }],
        });
        assert.match(value.rows[0].at, /^2026-01-02 03:04:05\.678(000)?\+00(:00)?$/);
        const left = script(h, "typo.mjs", 'await db.query("select nmae")').with(5, target);
        assert.equal((await h.cli(...left)).error.code, "QueryInvalid");
      })
    ),

    ...Object.entries(ENDINGS).flatMap(([server, all]) =>
      all.map((how) =>
        t.test(`what a script left running on ${server} ends: ${how}`, async (t) => {
          const h = await setup(t);
          const db = server.endsWith("bouncer") ? how : "shop";
          const user = how === "full" ? `limited_${server}` : "owner";
          await h.add("owner", h.uri(user, server, `/${db}`));
          await h.add("beside", h.uri("owner", server.endsWith("bouncer") ? "plain" : server));
          const query = async (sql) => (await h.on("beside").ok("query", sql)).rows;
          const table = `left_${server}_${how}`;
          await query(`create table ${table} (id int4)`);
          const clients = how === "full" ? 3 : 1;
          const args = script(
            h,
            "left.mjs",
            `const clients = await Promise.all(Array.from({ length: ${clients} }, () => db.connect()));
            if (${how === "midway"}) {
              await clients[0].query("begin");
              await clients[0].query("insert into ${table} values (2)");
            }
            const name = ${how === "renamed"} ? "set_config('application_name', 'mine', false)," : "";
            // It commits by itself, whether or not its client is still there.
            for (const client of clients)
              client.query(\`with slept as materialized (select \${name} pg_sleep(8))
                insert into ${table} select 1 from slept\`).catch(() => {});
            setTimeout(() => {
              writeFileSync(${JSON.stringify(h.file("ready"))}, "");
              ${how === "crashed" ? "process.exit(1)" : "while (true) {}"}
            }, 1000);
            await new Promise(() => {});`,
            ...["--timeout", how === "late" || how === "full" ? "5s" : "0"]
          );
          const { child, done } = h.start(args.with(5, db), "");
          const running = () => active(`insert into ${table} select`, server);
          await until(() => existsSync(h.file("ready")));
          const started = Date.now();
          if (how !== "crashed") assert.equal(await running(), clients);
          if (how === "full" && !server.endsWith("bouncer")) {
            const another = await h.cli("query", "select 1", "-c", "owner", "-d", db);
            assert.match(another.error.message, /no free connection/);
          }
          if (how === "blocked") await h.cli("connection", "remove", "owner", "-e", "work");
          const alone = how === "crashed" || how === "late" || how === "full";
          if (!alone) child.kill("SIGINT");
          assert.equal((await done).code, alone ? 1 : 130);
          await until(async () => (await running()) === 0);
          // Long enough for it to have finished, had it not ended.
          await delay(started + 9000 - Date.now());
          assert.deepEqual(await query(`select id from ${table}`), []);
          // Nothing holds a lock on it.
          await query(`drop table ${table}`);
        })
      )
    ),

    ...["bouncer", "old_bouncer"].map((server) =>
      t.test(`the end of a script leaves other clients of ${server} alone`, async (t) => {
        const h = await setup(t);
        await h.add("owner", h.uri("owner", server, "/shared"));
        const mark = `long on ${server}`;
        const args = script(
          h,
          "shared.mjs",
          // Each gets one of the two connections. The first one leaves its connection to others.
          `void db.query("select pg_sleep(60), '${mark}'");
          const client = await db.connect();
          await client.query("select pg_sleep(0.5)");
          writeFileSync(${JSON.stringify(h.file("ready"))}, "");
          while (true) {}`
        );
        const other = new Client(h.uri("owner", server, "/shared"));
        t.after(() => other.end());
        other.on("error", () => {});
        const table = `kept_beside_${server}`;
        await interrupted(
          h,
          async () => {
            await until(() => existsSync(h.file("ready")));
            assert.equal(await active(mark), 1);
            // Like any client that doesn't set a name.
            await other.connect();
            await other.query("begin");
            await other.query(`create table ${table} as select 1 as id`);
          },
          ...args.with(5, "shared")
        );
        await until(async () => (await active(mark)) === 0);
        await delay(1000);
        await other.query("commit");
        assert.equal((await other.query(`select id from ${table}`)).rows.length, 1);
      })
    ),

    t.test("one script copies from MongoDB to Postgres", async (t) => {
      const { address, admin, password } = await mongodb(t);
      const h = await setup(t);
      const { data } = await h.add("owner", h.uri("owner", "plain"));
      assert(data);
      const orders = admin.db("shop").collection("orders");
      await orders.insertMany(
        [1, 2, 3].map((n) => ({ n, total: BSON.Decimal128.fromString("1.50") }))
      );
      const added = await h.add(
        "mongo",
        `mongodb://admin:${password}@${address}/?directConnection=true`
      );
      assert(added.ok);
      const body = (target, source) => `
        const pg = ${target}, mongo = ${source};
        await pg.query("create table if not exists orders (id text primary key, n int4, total numeric)");
        const client = await pg.connect();
        try {
          await client.query("begin");
          for await (const { _id, n, total } of mongo.collection("orders").find())
            await client.query("insert into orders values ($1, $2, $3) on conflict do nothing", [_id, n, total]);
          await client.query("commit");
        } finally {
          client.release();
        }
        return (await pg.query("select id, total from orders order by n")).rows;`;
      const ids = (await orders.find().sort({ n: 1 }).toArray()).map(({ _id }) =>
        _id.toHexString()
      );
      const expected = ids.map((id) => ({ id, total: "1.50" }));
      const own = script(
        h,
        "copy.mjs",
        body("db", 'await connect({ connection: "mongo", db: "shop" })')
      );
      assert.deepEqual((await h.cli(...own)).data?.value, expected);
      const other = script(
        h,
        "copy-back.mjs",
        body('await connect({ connection: "owner", db: "shop" })', "db")
      );
      const { value } = (await h.cli(...other.with(3, "mongo"))).data;
      assert.deepEqual(value, expected);

      // Whole documents and the kinds of value that Postgres reads in its own way.
      h.env.TZ = "America/New_York";
      await h.run("server", "stop");
      const whole = script(
        h,
        "documents.mjs",
        `const pg = await connect({ connection: "owner", db: "shop" });
        const documents = db.collection("documents");
        const at = new Date("2026-07-02T03:04:05.678Z");
        const uuid = new bson.UUID("6c9b54c7-c8d0-48f5-b60d-91e23861f06a");
        await documents.insertOne({ big: bson.Long.MAX_VALUE, amount: bson.Decimal128.fromString("1.50"), at, uuid });
        const doc = await documents.findOne({}, { projection: { _id: 0 } });
        await pg.query("create table documents (doc jsonb, empty jsonb, list document[], at timestamp, old timestamptz, ancient timestamp, id uuid)");
        await pg.query("insert into documents values ($1, $2, $3, $4, $5, $6, $7)", [doc, [], [[], doc.big, null], at,
          new Date("1800-01-01T00:00:00Z"), new Date("-000043-03-15T00:00:00Z"), new bson.Binary(uuid.buffer, 4)]);
        return (await pg.query({ text: "select doc::text, empty::text, list::text, at::text, old::text, ancient::text, id::text from documents", rowMode: "array" })).rows[0];`
      );
      const { data: kept, error } = await h.cli(...whole.with(3, "mongo"));
      assert.deepEqual(
        kept?.value,
        [
          '{"at": "2026-07-02T03:04:05.678Z", "big": 9223372036854775807, "uuid": "6c9b54c7-c8d0-48f5-b60d-91e23861f06a", "amount": 1.50}',
          ...["[]", "{[],9223372036854775807,NULL}", "2026-07-02 03:04:05.678"],
          ...["1800-01-01 00:00:00+00", "0044-03-15 00:00:00 BC"],
          "6c9b54c7-c8d0-48f5-b60d-91e23861f06a",
        ],
        error?.message
      );
    }),

    t.test("a cancelled statement writes nothing over a slow network", async (t) => {
      const h = await setup(t);
      await Promise.all(
        ["mood[]", "int4[]", "late int4[]"].map(async (name) => {
          const connection = name.replace(/\W+/g, "-");
          const proxy = await distant(t, pg.ports.plain);
          const uri = h.uri("owner", "plain");
          await h.add(connection, uri.replace(/:\d+\//, `:${proxy.address().port}/`));
          const type = name.replace("late ", "");
          const value = type === "mood[]" ? "ok" : 1;
          const args = [
            "query",
            `insert into cancelled select '${name}' from (select pg_sleep(1)) s where $1::${type} is not null`,
            ...["--params", JSON.stringify([[value]])],
          ];
          if (name === type)
            return interrupted(
              h,
              () => once(proxy, "waiting"),
              ...[...args, "-c", connection, "-d", "shop"]
            );
          assert.equal((await h.on(connection).error(...args)).code, "DatabaseTimedOut");
        })
      );
      await delay(2000);
      await h.add("owner", h.uri("owner", "plain"));
      const { rows } = await h.on("owner").ok("query", "select tag from cancelled");
      assert.deepEqual(rows, []);
    }),

    t.test("PgBouncer in transaction mode", async (t) => {
      const h = await setup(t);
      const added = await h.add("alias", h.uri("reader", "bouncer", "/alias"));
      assert(added.data.databases.includes("alias"));
      assert.equal((await h.cli("tables", "-c", "alias", "-d", "alias")).ok, true);

      // PgBouncer has one server connection for each database and user, so the insert has to wait.
      await h.add("queue", h.uri("owner", "bouncer", "/queue"));
      const queue = ["-c", "queue", "-d", "queue"];
      const busy = h.cli("query", "select pg_sleep(4), 'pool is busy'", ...queue);
      await until(async () => (await active("pool is busy")) === 1);
      const insert = "insert into marks values ('queued')";
      await interrupted(h, () => delay(1000), "query", insert, ...queue);
      assert((await busy).ok);
      assert.deepEqual((await h.cli("query", "select * from marks", ...queue)).data.rows, []);
      const params = ["--params", `[[1], ["ok"]]`];
      const arrays = await h.cli("query", "select $1::jsonb, $2::mood[]", ...params, ...queue);
      assert.deepEqual(arrays.data.rows, [[[1], ["ok"]]]);
    }),

    t.test("explore and query CockroachDB", async (t) => {
      const h = await setup(t);
      for (const user of ["owner", "reader"])
        assert((await h.add(user, h.uri(user, "cockroach"))).ok);
      await explore(h);
    }),

    t.test("sslmode does what it does in psql", async (t) => {
      const h = await setup(t);
      const cases = [];
      for (const server of ["plain", "tls"])
        for (const host of ["localhost", "127.0.0.1"])
          for (const mode of [
            undefined,
            "disable",
            "allow",
            "prefer",
            "require",
            "verify-ca",
            "verify-full",
          ])
            for (const ca of [undefined, "ca", "other-ca"]) {
              const query = [mode && `sslmode=${mode}`, ca && `sslrootcert=${pg.certs}/${ca}.crt`];
              cases.push({ user: "owner", server, host, query: query.filter(Boolean).join("&") });
            }
      for (const server of ["plain", "tls"])
        for (const mode of ["disable", "allow", "prefer", "require"])
          for (const binding of ["disable", "prefer", "require"])
            cases.push({
              user: "owner",
              server,
              host: "localhost",
              query: `sslmode=${mode}&channel_binding=${binding}`,
            });
      for (const query of [
        "sslmode=disable&sslmode=require",
        "sslmode=require&sslmode=disable",
        "channel_binding=yes",
        "sslmod=require",
        "ssl=1",
        "ssl=require",
        "ssl=on",
        "ssl=true",
        "requiressl=1",
        "requiressl=0",
        "sslmode=disable&ssl=true",
        "ssl=true&sslmode=disable",
        "sslmode=disable&requiressl=1",
        "sslmode=",
        "sslmode=require&sslmode=",
        "channel_binding=",
        "channel_binding=require&channel_binding=disable",
        "gssencmode=require",
        "gssencmode=disable",
        "gssencmode=",
      ])
        for (const server of ["plain", "tls"])
          cases.push({ user: "owner", server, host: "localhost", query });
      const client = `sslcert=${pg.certs}/client.crt&sslkey=${pg.certs}/client.key`;
      for (const query of [
        "",
        client,
        `${client}&sslmode=disable`,
        `${client}&channel_binding=require`,
      ])
        cases.push({ user: "certuser", server: "tls", host: "localhost", query });
      const outcomes = { both: 0, neither: 0 };
      let next = 0;
      const worker = async () => {
        for (let i = next++; i < cases.length; i = next++) {
          const { user, server, host, query } = cases[i];
          const uri = h.uri(user, server, `/shop?${query}`, host);
          const beside = uri.replace(`:${pg.ports[server]}/`, `:${pg.inside[server]}/`);
          const [psql, runnel] = await Promise.all([
            pg.psql("-d", beside, "-c", "select 1").then(
              () => true,
              () => false
            ),
            h.add(`case-${i}`, uri),
          ]);
          assert.equal(
            runnel.ok,
            psql,
            `${user}@${host} ${server} ?${query}: ${JSON.stringify(runnel)}`
          );
          outcomes[psql ? "both" : "neither"]++;
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      t.diagnostic(`${cases.length} connection strings: ${JSON.stringify(outcomes)}`);
      assert(outcomes.both > 20 && outcomes.neither > 20);

      // Nothing else uses this server. Postgres finds no hash in the first certificate, and the
      // driver none in the second.
      const secured = "select ssl::text from pg_stat_ssl where pid = pg_backend_pid()";
      for (const certificate of ["ed25519", "pss-sha1"]) {
        await pg.certify(certificate);
        for (const query of ["sslmode=prefer", "sslmode=require", "channel_binding=disable"]) {
          const name = `${certificate}-${query.replace("=", "-")}`;
          const added = await h.add(name, h.uri("owner", "tls", `/shop?${query}`, "localhost"));
          assert(added.ok, `${name}: ${JSON.stringify(added)}`);
          assert.deepEqual((await h.on(name).ok("query", secured)).rows, [["true"]]);
        }
        const bound = h.uri("owner", "tls", "/shop?channel_binding=require", "localhost");
        const { error } = await h.add(`${certificate}-bound`, bound);
        assert.match(error.message, /certificate .* channel_binding=disable/);
      }
    }),

    t.test("no password in processes or files", async (t) => {
      const h = await setup(t);
      await h.add("owner", h.uri("owner", "plain"));
      const { done } = h.start(
        ["query", "select pg_sleep(2), 'looking around'", "-c", "owner", "-d", "shop"],
        ""
      );
      await until(async () => (await active("looking around")) === 1);
      const mine = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes(h.pkg));
      assert(mine.length >= 2);
      h.check(mine.join("\n"));
      const { stdout, stderr } = await done;
      h.check(stdout + stderr);
      for (const entry of readdirSync(h.dir, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name);
        // The stand-in for the operating system's credential storage is where it belongs.
        if (!entry.isFile() || entry.name === "keyring.json" || path.startsWith(h.pkg)) continue;
        assert(!readFileSync(path).includes(pg.password), path);
      }
    }),
  ]);
});
