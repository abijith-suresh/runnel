import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { BSON, MongoClient } from "mongodb";
import { harness, until } from "../apps/cli/test/harness.mts";
import { atExit, pull } from "./containers.mjs";

const IMAGE = "docker.io/mongodb/mongodb-community-server:8.0.40-ubuntu2204";

test("authenticated MongoDB replica set", async (t) => {
  await pull(IMAGE);
  const name = `runnel-check-${randomUUID()}`;
  const podman = (args, input) => execFileSync("podman", args, { input, encoding: "utf8" }).trim();
  atExit("rm", "--force", "--ignore", "--volumes", "--time", "0", name);
  podman([
    "run",
    "--pull=never",
    "--rm",
    "--detach",
    "--name",
    name,
    "--publish",
    "127.0.0.1::27017",
    "--entrypoint",
    "bash",
    IMAGE,
    "-ec",
    "umask 077; head -c 48 /dev/urandom | base64 > /tmp/key; exec mongod --replSet rs --keyFile /tmp/key --bind_ip_all",
  ]);
  const address = podman(["port", name, "27017"]);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const base = `mongodb://${address}/?directConnection=true`;
  const password = randomUUID();
  const admin = new MongoClient(base, { auth: { username: "admin", password } });
  t.after(() => admin.close());
  await until(async () => {
    const probe = new MongoClient(base, { serverSelectionTimeoutMS: 500 });
    try {
      await probe.db().command({ ping: 1 });
      return true;
    } catch {
      return false;
    } finally {
      await probe.close();
    }
  });
  // Only a loopback client inside the container can bootstrap the first user.
  podman(
    [
      "exec",
      "-i",
      name,
      "mongosh",
      "--quiet",
      "--eval",
      `
    rs.initiate({_id:"rs",members:[{_id:0,host:"localhost:27017"}]});
    const deadline = Date.now() + 15000;
    while (!db.hello().isWritablePrimary && Date.now() < deadline) sleep(100);
    db.getSiblingDB("admin").createUser({
      user:"admin",pwd:require("fs").readFileSync(0,"utf8"),roles:["root"]
    });
  `,
    ],
    password
  );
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
