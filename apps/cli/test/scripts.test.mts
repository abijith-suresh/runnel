import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { harness, until } from "./harness.mts";
import { mongod } from "./mongod.mts";

async function fixture(t: TestContext) {
  const h = harness(t);
  const databases = ["shop", "reports"];
  const mongo = await mongod(t, { databases });
  const { api } = await h.pair();
  const pair = { env: "local", connection: "primary" };
  assert((await api("connection add", { ...pair, uri: mongo.uri })).ok);
  const path = h.file("entry #%.mjs");
  const args = ["run", path, "-d", "shop"];
  const script = (body: string) => writeFileSync(path, body);
  return { ...h, ...mongo, databases, args, script };
}

/** A connection a script holds for as long as its process lives, because the system closes it with
 * the process. A process ID can't show that: Windows soon gives it to another process. */
async function lifeline(t: TestContext) {
  let held = false;
  let ended = false;
  const server = createServer((socket) => {
    held = true;
    // A killed process can end its connection with a reset. Neither this nor the listener may keep
    // a failed test running while the script lives on.
    socket.on("error", () => {}).resume();
    socket.unref().on("close", () => {
      ended = true;
    });
  }).unref();
  t.after(() => server.close());
  await once(server.listen(0, "127.0.0.1"), "listening");
  const { port } = server.address() as AddressInfo;
  return {
    /** Script source that takes the connection. */
    hold: `{const net=await import("node:net");await new Promise(done=>net.connect(${port},"127.0.0.1",done))}`,
    held: () => held,
    ended: () => ended,
  };
}

test("one script can connect, commit a transaction and return native BSON", async (t) => {
  const f = await fixture(t);
  f.script(`
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    export default async ({db,bson,connect,args,signal})=>{
      writeFileSync('from-script.txt', '');
      const [a,b]=await Promise.all([connect({db:"reports"}),connect({db:"shop"})]);
      assert(a.client===b.client && b.client===db.client);
      const items=db.collection("items");
      assert(!signal.aborted);
      for(const handle of [db,db.client,items,items.find(),db.runCursorCommand({find:"items"})])
        assert(Object.isFrozen(Object.getPrototypeOf(handle)));
      const doc={name:args[0]};
      await db.client.withSession(s=>s.withTransaction(async session=>{
        assert.equal(session,s);
        await items.insertOne(doc,{session});
        await items.updateOne({},{$set:{active:true}},{session});
      }));
      const stored=await items.findOne({},{maxTimeMS:100});
      assert(stored._id instanceof bson.ObjectId && stored._id.equals(doc._id));
      console.log('discard'); console.error('discard');
      return {name:stored.name,db:a.databaseName,id:stored._id,n:bson.Long.MAX_VALUE,large:2**60,
        buffer:Buffer.from([1,2]),date:new Date(0),regex:/abc/i};
    };`);
  const { stdout, stderr, code } = await f.run(...f.args, "--timeout", "5s", "--", "Ada");
  assert.equal(code, 0, stdout);
  assert.equal(stderr, "");
  assert(existsSync(join(f.dir, "from-script.txt")), "relative paths use the caller's directory");
  const { id, ...value } = JSON.parse(stdout).data.value;
  assert.match(id.$oid, /^[a-f0-9]{24}$/);
  assert.deepEqual(value, {
    name: "Ada",
    db: "reports",
    n: { $numberLong: "9223372036854775807" },
    large: { $numberDouble: "1152921504606846976.0" },
    buffer: { $binary: { base64: "AQI=", subType: "00" } },
    date: { $date: { $numberLong: "0" } },
    regex: { $regularExpression: { pattern: "abc", options: "i" } },
  });
  const { maxTimeMS, lsid, startTransaction } = await f.waitFor("insert");
  assert(startTransaction && maxTimeMS > 0 && maxTimeMS <= 5000);
  const { lsid: committed } = await f.waitFor("commitTransaction");
  const { maxTimeMS: short } = await f.waitFor("find");
  const { killSessions } = await f.waitFor("killSessions");
  assert.deepEqual(committed, lsid);
  assert.equal(short, 100);
  assert.deepEqual(killSessions[0], lsid);
});

test("script results reject silent data loss without invoking getters or proxy traps", async (t) => {
  const f = await fixture(t);
  for (const expression of [
    "db",
    "db.client",
    "db.collection('items').find()",
    "({x:undefined})",
    "[()=>1]",
    "({x:Symbol()})",
    "new Set()",
    "new Date(NaN)",
    "new (class Example {})()",
    "(()=>{const o={};o.o=o;return o})()",
    "({get x(){process.exit(1)}})",
    "new Proxy({},{get(){process.exit(1)},ownKeys(){process.exit(1)}})",
  ]) {
    f.script(`export default ({db})=>${expression}`);
    await f.error("ResultInvalid", ...f.args);
  }
  f.script('export default ()=>"x".repeat(512*1024)');
  await f.error("ResultTooLarge", ...f.args);
  f.script('export default ({bson})=>new bson.Code("return x",{x:bson.Long.MAX_VALUE})');
  await f.error("ResultInexact", ...f.args, "--format", "json");
  f.script("export default ()=>undefined");
  assert.equal((await f.ok(...f.args, "--timeout", "0")).value, null);
});

test("exits and asynchronous failures after return fail the run without replay", async (t) => {
  const f = await fixture(t);
  for (const code of [
    "process.exit(0)",
    "setImmediate(()=>{throw Error('private')})",
    "setImmediate(()=>Promise.reject('private'))",
  ]) {
    f.script(`export default ()=>{ ${code};return true }`);
    assert(!(await f.error("ScriptFailed", ...f.args)).includes("private"));
  }
  f.script('export default ({connect})=>connect({db:"missing"})');
  await f.error("DatabaseNotFound", ...f.args);
  f.script('export default ({connect})=>connect({db:""})');
  await f.error("InputInvalid", ...f.args);
  // Created since the connection was added. One question is enough for both.
  f.databases.push("fresh");
  const asked = () => f.commands.filter((c) => "listDatabases" in c).length;
  const before = asked();
  f.script(
    'export default async ({connect})=>[(await connect({db:"fresh"})).databaseName,!!await connect({db:"fresh"})]'
  );
  assert.deepEqual((await f.ok(...f.args)).value, ["fresh", true]);
  assert.equal(asked(), before + 1);
  f.script("export default 1");
  await f.error("ScriptInvalid", ...f.args);
  f.script(`export default ({signal,connect})=>{
    signal.addEventListener('abort',()=>connect({db:'reports'}).then(()=>process.exit(1),e=>{if(e.code!=="ScriptEnded")process.exit(1)}));
    return true;
  }`);
  assert.equal((await f.ok(...f.args)).value, true);
});

for (const mode of ["cancel", "deadline", "crash"]) {
  test(`${mode} ends the fork and its database session`, async (t) => {
    const f = await fixture(t);
    const life = await lifeline(t);
    f.script(`
      export default async ({db})=>{
        const session=db.client.startSession();
        session.startTransaction();
        await db.collection("items").insertOne({x:1},{session});
        ${life.hold}
        ${mode === "crash" ? "process.exit(1)" : "while(true){}"}
      }`);
    const { child, done } = f.start([...f.args, "--timeout", mode === "deadline" ? "1500ms" : "0"]);
    await until(life.held);
    if (mode === "cancel") child.kill("SIGTERM");
    const reply = await done;
    if (mode === "cancel") {
      if (process.platform !== "win32") assert.equal(reply.code, 143);
    } else
      assert.equal(
        JSON.parse(reply.stdout).error.code,
        mode === "crash" ? "ScriptFailed" : "ScriptTimedOut"
      );
    const { lsid, startTransaction } = await f.waitFor("insert");
    assert(startTransaction);
    await until(() => f.commands.some(({ killSessions }) => killSessions));
    const { killSessions } = await f.waitFor("killSessions");
    assert.deepEqual(killSessions, [lsid]);
    assert(life.ended(), "the script's process is still there");
    assert.equal(f.commands.filter((c) => "insert" in c).length, 1);
  });
}

test("a blocked script does not outlive a killed server", async (t) => {
  const f = await fixture(t);
  const life = await lifeline(t);
  f.script(`export default async ()=>{${life.hold};while(true){}}`);
  const { done } = f.start([...f.args, "--timeout", "0"]);
  await until(life.held);
  process.kill(JSON.parse(readFileSync(f.file("server/server.json"), "utf8")).pid, "SIGKILL");
  assert.equal(JSON.parse((await done).stdout).error.code, "OutcomeUnknown");
  await until(life.ended);
  await f.ok("connection", "list");
});

test("a script's session ends even when its connection was removed meanwhile", async (t) => {
  const f = await fixture(t);
  // A new server has no client for the connection yet.
  await f.ok("server", "stop");
  const marker = f.file("inserted");
  f.script(`
    import {writeFileSync} from "node:fs";
    export default async ({db})=>{
      await db.client.withSession(async session=>{
        session.startTransaction();
        await db.collection("items").insertOne({x:1},{session});
        writeFileSync(${JSON.stringify(marker)},"");
        while(true){}
      });
    }`);
  const { child, done } = f.start(f.args);
  await until(() => existsSync(marker));
  await f.ok("connection", "remove", "primary", "-e", "local");
  child.kill("SIGTERM");
  await done;
  const { lsid } = await f.waitFor("insert");
  const { killSessions } = await f.waitFor("killSessions");
  assert.deepEqual(killSessions, [lsid]);
});

test("handles, driver errors, process arguments, environment and IPC contain no connection string", async (t) => {
  const f = await fixture(t);
  const vault = f.file("keyring.json");
  const key = Object.keys(JSON.parse(readFileSync(vault, "utf8")))[0] as string;
  const credential = f.uri.replace("://", "://fixture-user:fixture-password@");
  writeFileSync(vault, JSON.stringify({ [key]: credential }));
  const entry = join(f.pkg, "dist", "script.js");
  const traffic = f.file("ipc");
  writeFileSync(
    entry,
    `
    import {appendFileSync as record} from 'node:fs';
    const log=x=>record(${JSON.stringify(traffic)},JSON.stringify(x)+"\\n");
    log([process.argv,process.env]);
    process.on('message',log);
    const original=process.send;
    process.send=function(message,...args){log(message);return original.call(this,message,...args)};
  ${readFileSync(entry, "utf8")}`
  );
  f.script(`
    import assert from 'node:assert/strict';
    import {getEventListeners} from 'node:events';
    import {inspect} from 'node:util';
    export default async ({db,connect,signal})=>{
      const other=await connect({db:'reports'});
      const collection=db.collection("items");
      const error=await collection.findOne().catch(e=>e);
      assert.equal(error.code,18);
      for(const handle of [db,db.client,other,db.admin(),collection,collection.find(),error]){
        for(const key of ["s","options","credentials","uri","url","password"]){
          assert.equal(handle[key],undefined);
          assert(!Reflect.ownKeys(handle).includes(key));
        }
        const text=[inspect(handle,{showHidden:true,showProxy:true}),JSON.stringify(handle),String(handle)];
        assert.doesNotMatch(text.join(" "),/fixture-user|fixture-password|mongodb:\\/\\//);
      }
      assert.equal(getEventListeners(signal,"abort").length,0);
      const listeners=new Set();
      const {addEventListener}=signal;
      signal.addEventListener=function(type,listener,...rest){
        listeners.add(listener);
        return addEventListener.call(this,type,listener,...rest);
      };
      await collection.findOne({},{signal}).catch(()=>{});
      // The driver has its own when a script hands it the signal.
      for(const listener of listeners)assert.equal(listener.call(signal),undefined);
      return listeners.size>0;
    }`);
  assert.equal((await f.ok(...f.args)).value, true);
  const messages = readFileSync(traffic, "utf8");
  assert.match(messages, /keyring:runnel/);
  assert.doesNotMatch(messages, /fixture-user|fixture-password|mongodb:\/\//);
});

test("failed spawns release the four script slots", async (t) => {
  const h = harness(t);
  const executable = h.file("missing");
  const preload = `process.execPath=${JSON.stringify(executable)}`;
  const server = spawn(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      join(h.pkg, "dist", "server.js"),
    ],
    { env: h.env, stdio: "ignore" }
  );
  const closed = once(server, "close");
  t.after(async () => {
    server.kill("SIGKILL");
    await closed;
  });
  await until(() => existsSync(h.file("server/server.json")));
  const m = await mongod(t);
  const { api } = await h.pair();
  const target = { env: "work", connection: "primary" };
  assert((await api("connection add", { ...target, uri: m.uri })).ok);
  for (let i = 0; i < 5; i++) await h.error("ScriptFailed", "run", "unused.mjs", "--timeout", "3s");
});
