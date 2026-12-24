import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { MongoClient } from "mongodb";
import { until } from "../apps/cli/test/harness.mts";

/** Starts an authenticated replica set of one, bound to 127.0.0.1. It is gone after the test. */
export async function mongodb(t) {
  const name = `runnel-check-${randomUUID()}`;
  // Other checks go on meanwhile.
  const podman = async (args, input = "") => {
    const child = spawn("podman", args, { stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.end(input);
    const [output, [code]] = await Promise.all([text(child.stdout), once(child, "close")]);
    assert.equal(code, 0, `podman ${args[0]} failed`);
    return output.trim();
  };
  await podman([
    "run",
    "--rm",
    "--detach",
    "--name",
    name,
    "--publish",
    "127.0.0.1::27017",
    "--entrypoint",
    "bash",
    "docker.io/mongodb/mongodb-community-server:8.0-ubuntu2204",
    "-ec",
    "umask 077; head -c 48 /dev/urandom | base64 > /tmp/key; exec mongod --replSet rs --keyFile /tmp/key --bind_ip_all",
  ]);
  t.after(() => podman(["rm", "--force", "--volumes", name]));
  const address = await podman(["port", name, "27017"]);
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
  await podman(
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
  return { address, admin, password };
}
