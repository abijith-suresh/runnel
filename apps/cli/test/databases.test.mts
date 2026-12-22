import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { BSON } from "mongodb";
import { ERRORS, LIMITS } from "../src/protocol.ts";
import { deleteCredential, readCredential, storeCredential } from "../src/server/credentials.ts";
import { makeDatabases } from "../src/server/databases.ts";
import { mongod } from "./mongod.mts";

const keyring =
  "data:text/javascript," +
  encodeURIComponent(`
export const values=new Map();
export class AsyncEntry {
  constructor(service,id) {this.id=id}
  async setPassword(value) {
    values.set(this.id,value);
    if(value==="partial") throw Error("private failure");
  }
  async getPassword(){return values.get(this.id)??null}
  async deleteCredential(){return values.delete(this.id)}
}`);
registerHooks({
  resolve(name, context, next) {
    return name === "@napi-rs/keyring" ? { url: keyring, shortCircuit: true } : next(name, context);
  },
});

test("native failures are sanitized and roll back partial writes", async () => {
  const { values } = await import(keyring);
  await assert.rejects(storeCredential("partial"), {
    code: "CredentialStoreUnavailable",
    message: ERRORS.CredentialStoreUnavailable,
  });
  assert.equal(values.size, 0);
  await assert.rejects(readCredential("keyring:runnel/../other"), { code: "CatalogInvalid" });
  if (process.platform === "win32")
    await assert.rejects(storeCredential(`${"x".repeat(1279)}🚦`), { code: "CredentialTooLarge" });
});

test("offline identification, isolated checks and authentication failures", async (t) => {
  const m = await mongod(t, {
    onCommand: (command) =>
      "listDatabases" in command ? { ok: 0, code: 13, errmsg: "private" } : undefined,
  });
  const scope = Scope.makeUnsafe();
  t.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const databases = await Effect.runPromise(Scope.provide(makeDatabases(0), scope));
  for (const input of [
    "mongodb://host:0",
    "mongodb://user:%zz@host",
    "mongodb://a,,b",
    "mongodb://a:65536",
    "mongodb://localhost/?unknownOption=value",
    "mongodb+srv://host,other",
    "mongodb://host:bogus",
    "mongodb://host/%zz",
    "other://private",
  ])
    await assert.rejects(Effect.runPromise(databases.identify(input)), {
      code: "ConnectionInvalid",
      message: ERRORS.ConnectionInvalid,
    });
  assert.deepEqual(
    await Effect.runPromise(
      databases.identify("mongodb://user:private@host,other:123/shop?authSource=admin")
    ),
    { provider: "mongodb", host: "host,other:123" }
  );
  assert.equal(m.commands.length, 0);
  assert.equal((await Effect.runPromise(databases.check(m.uri))).databases, null);
  await assert.rejects(
    Effect.runPromise(databases.check(m.uri.replace("://", "://user:private@"))),
    { code: "AuthenticationFailed", message: ERRORS.AuthenticationFailed }
  );
});

test("concurrent callers share the same client until interruption, including with idle expiry disabled", async (t) => {
  const m = await mongod(t);
  const scope = Scope.makeUnsafe();
  t.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const databases = await Effect.runPromise(Scope.provide(makeDatabases(0), scope));
  const connection = { provider: "mongodb", secretRef: await storeCredential(m.uri) };
  const get = () => Effect.runPromise(databases.use(connection, async (client) => client));
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(a, b);
  assert.equal(await get(), a);
  const entered = Promise.withResolvers<AbortSignal>();
  const cancel = new AbortController();
  const blocked = Effect.runPromise(
    databases.use(connection, (_, signal) => {
      entered.resolve(signal);
      return new Promise(() => {});
    }),
    { signal: cancel.signal }
  );
  const signal = await entered.promise;
  cancel.abort();
  await assert.rejects(blocked);
  assert.equal(signal.aborted, true);
  assert.notEqual(await get(), a);
  const kept = await get();
  await Effect.runPromise(databases.forget(connection));
  const last = await get();
  assert.notEqual(last, kept);
  // A new idle time also reaches the client that is already open.
  await Effect.runPromise(databases.keep(1));
  const brief = await get();
  assert.notEqual(brief, last);
  await delay(50);
  assert.notEqual(await get(), brief);
  await Effect.runPromise(databases.keep(0));
  await deleteCredential(connection.secretRef);
  connection.secretRef = "keyring:runnel/missing";
  await assert.rejects(get(), { code: "CredentialNotFound" });
  (await import(keyring)).values.set("missing", m.uri);
  assert.notEqual(await get(), a);
});

test("queries keep all predicates and BSON types, bound results and close partial cursors", async (t) => {
  const names = Array.from({ length: LIMITS.names + 1 }, (_, i) => String(i));
  const long = BSON.Long.MAX_VALUE;
  const documents: Array<Record<string, unknown>> = [{ n: long }, { n: 3 }, { n: 5 }];
  const m = await mongod(t, { databases: names, collections: names, documents });
  const { mongodb } = await import("../src/providers/mongodb/index.ts");
  const client = mongodb.open(m.uri);
  t.after(() => client.close());
  const signal = AbortSignal.timeout(5000);
  const input = { collection: "1", format: "ejson" as const };
  const result = await client.databases(signal);
  assert.equal(result.truncated, true);
  assert.equal(result.databases.length, LIMITS.names);
  const list = await client.collections("shop", signal);
  assert.equal(list.truncated, true);
  assert.equal(list.collections.length, LIMITS.names);
  assert.equal((await client.describe("shop", input, signal)).indexes.length, 1);
  const query = {
    name: { $regex: "^a", $ne: "abc" },
    code: { $code: "return n", $scope: { n: { $regex: "n", $ne: "a" } } },
    n: { $numberLong: long.toString() },
  };
  assert.deepEqual(
    await client.find(
      "shop",
      {
        ...input,
        filter: JSON.stringify(query),
        limit: 1,
        sort: '{"n":-1}',
        projection: '{"n":1}',
      },
      signal
    ),
    { documents: [{ n: query.n }], truncated: "documents" }
  );
  const { filter, sort, projection } = await m.waitFor("find");
  assert.deepEqual(filter.name, query.name);
  assert.deepEqual(filter.code.scope, query.code.$scope);
  assert.deepEqual(filter.n, long);
  assert.deepEqual(sort, { n: -1 });
  assert.deepEqual(projection, { n: 1 });
  await assert.rejects(client.find("shop", { ...input, format: "json" }, signal), {
    code: "ResultInexact",
  });
  assert.equal(await client.count("shop", input, signal), 3);
  documents[0] = { n: new BSON.BSONRegExp("(?i)a b", "x") };
  const regex = { $regularExpression: { pattern: "(?i)a b", options: "x" } };
  assert.deepEqual((await client.find("shop", { ...input, limit: 1 }, signal)).documents, [
    { n: regex },
  ]);
  documents[0] = { n: "é".repeat(LIMITS.resultBytes / 2) };
  const pipeline = '[{"$match":{"active":true}},{"$merge":"target"}]';
  assert.deepEqual(await client.aggregate?.("shop", { ...input, pipeline, limit: 1 }, signal), {
    documents: [],
    truncated: "bytes",
  });
  assert(m.commands.some(({ pipeline }) => pipeline?.[1]?.$merge === "target"));
  await client.aggregate?.("shop", { ...input, pipeline: "[]", limit: 1 }, signal);
  assert(m.commands.some((x) => "killCursors" in x));
});

test("driver errors, unsafe counts and nested malformed wrappers never echo input", async (t) => {
  const m = await mongod(t, {
    onCommand: (command) => {
      if ("find" in command) return { ok: 0, code: BSON.Long.fromNumber(13), errmsg: "private" };
      if ("aggregate" in command)
        return {
          cursor: {
            id: BSON.Long.ZERO,
            ns: "shop.items",
            firstBatch: [{ count: BSON.Long.MAX_VALUE }],
          },
        };
    },
  });
  const { mongodb } = await import("../src/providers/mongodb/index.ts");
  const client = mongodb.open(m.uri);
  t.after(() => client.close());
  const signal = AbortSignal.timeout(5000);
  const input = { collection: "items", format: "ejson" as const };
  for (const wrapper of [
    { $oid: "000000000000000000000001", extra: 1 },
    { $numberLong: "9223372036854775808" },
    { $numberInt: "1.5" },
    { $numberDouble: "1e999" },
    { $numberDecimal: "junk" },
    { $code: "return n", $scope: [] },
    { $binary: { base64: "AQ", subType: "00" } },
    { $timestamp: { t: 4294967296, i: 1 } },
    { $date: "2025-02-29T00:00:00Z" },
    { $date: { $numberLong: "8640000000000001" } },
    { $regularExpression: { pattern: "x", options: "z" } },
    { $minKey: 0 },
    { $scope: {} },
    { $undefined: 1 },
    { "nul\0key": true },
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const filter = JSON.stringify({ nested: [{ private: wrapper }] });
    await assert.rejects(client.find("shop", { ...input, filter }, signal), {
      code: "InputInvalid",
      message: ERRORS.InputInvalid,
    });
  }
  assert.equal(m.commands.length, 0);
  await assert.rejects(client.find("shop", input, signal), {
    code: "PermissionDenied",
    message: ERRORS.PermissionDenied,
  });
  await assert.rejects(client.count("shop", input, signal), { code: "ResultInexact" });
});
