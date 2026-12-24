import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { BSON } from "mongodb";
import { harness, until } from "../apps/cli/test/harness.mts";
import { mongodb } from "./mongodb-server.mjs";

test("authenticated MongoDB replica set", async (t) => {
  const { address, admin, password } = await mongodb(t);
  const db = admin.db("shop");
  const serial = "9007199254740993";
  await db
    .collection("orders")
    .insertMany([{ serial: BSON.Long.fromString(serial) }, { serial: BSON.Long.MAX_VALUE }]);
  const h = harness(t);
  const { api } = await h.pair();
  const secrets = [password, "mongodb://"];
  function check(text) {
    assert(!secrets.some((value) => text.includes(value)), "Credential leaked");
  }
  async function register(operation, role) {
    const user = `runnel_${role}`;
    const pwd = randomUUID();
    secrets.push(user, pwd);
    await db.command({ createUser: user, pwd, roles: [role] });
    const uri = `mongodb://${user}:${pwd}@${address}/shop?directConnection=true`;
    const reply = await api(operation, { env: "work", connection: "app", uri });
    check(JSON.stringify(reply));
    assert(reply.ok);
  }
  async function cli(...args) {
    const { code, stdout, stderr } = await h.run(...args);
    check(stdout + stderr);
    assert.equal(stderr, "");
    const reply = JSON.parse(stdout);
    assert.equal(code, reply.ok ? 0 : 1);
    assert.equal(reply.warning, undefined);
    return reply;
  }
  await register("connection add", "read");
  assert.deepEqual((await cli("databases")).data.databases, ["shop"]);
  const orders = ["orders", "-d", "shop"];
  assert.equal((await cli("count", ...orders)).data.count, 2);
  const found = (await cli("find", ...orders, "--limit", "1")).data;
  assert.equal(found.documents.length, 1);
  assert.equal(found.documents[0].serial.$numberLong, serial);
  assert.equal(found.truncated, "documents");
  const aggregate = ["aggregate", ...orders, "--pipeline"];
  const denied = await cli(...aggregate, '[{"$out":"copies"}]');
  assert.equal(denied.error.code, "PermissionDenied");
  assert.equal(await db.collection("copies").countDocuments(), 0);

  await register("connection replace", "readWrite");
  check(readFileSync(h.file("catalog.json"), "utf8"));
  const path = h.file("transaction.mjs");
  writeFileSync(
    path,
    `
    export default async ({db}) => {
      await db.client.withSession(s => s.withTransaction(async session => {
        await db.collection("orders").insertOne({committed:true}, {session});
      }));
      return true;
    };
  `
  );
  assert.equal((await cli("run", path, "-d", "shop")).data.value, true);
  assert.equal(await db.collection("orders").countDocuments({ committed: true }), 1);

  const pipeline = [
    { $project: { i: { $range: [0, 100000] } } },
    { $unwind: "$i" },
    { $project: { j: { $range: [0, 100000] } } },
    { $unwind: "$j" },
    { $count: "total" },
  ];
  const active = async () => {
    const { inprog } = await admin
      .db("admin")
      .command({ currentOp: 1, "command.aggregate": "orders" });
    return inprog.length;
  };
  const { child, done } = h.start([...aggregate, JSON.stringify(pipeline)], "");
  await until(async () => (await active()) > 0);
  child.kill("SIGINT");
  const cancelled = await done;
  check(cancelled.stdout + cancelled.stderr);
  assert.equal(cancelled.code, 130);
  await until(async () => (await active()) === 0);
  const history = (await cli("history")).data.entries;
  assert(history.some((entry) => entry.operation === "aggregate" && entry.error === "Cancelled"));
  check(readFileSync(h.file("history.jsonl"), "utf8"));
});
