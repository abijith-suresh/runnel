import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { type AddressInfo, createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { ServerRecord } from "../src/protocol.ts";

const { RUNNEL_TEST_PACKAGE } = process.env;
const root = RUNNEL_TEST_PACKAGE ?? fileURLToPath(new URL("..", import.meta.url));
const keyring = `
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const path=name=>join(process.env.RUNNEL_HOME,name);
const vault=path("keyring.json");
const read=()=>existsSync(vault)?JSON.parse(readFileSync(vault,"utf8")):{};
const write=entries=>writeFileSync(vault,JSON.stringify(entries),{mode:0o600});
export class AsyncEntry {
 constructor(service,id){this.id=id}
 async wait(){
   if(existsSync(path("locked")))throw new Error("locked");
   if(existsSync(path("slow"))){
     writeFileSync(path("waiting"),"");
     while(existsSync(path("slow")))await delay(10);
   }
 }
 async getPassword(){await this.wait();return read()[this.id]??null}
 async setPassword(value){
   await this.wait();
   write({...read(),[this.id]:value});
   if(existsSync(path("fail-write")))throw new Error(value);
 }
 async deleteCredential(){
   await this.wait();
   const entries=read();
   if(existsSync(path("fail-delete")))throw new Error(entries[this.id]);
   delete entries[this.id];
   write(entries);
   return true;
 }
}
`;

export async function until(ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10000;
  while (!(await ready())) {
    if (Date.now() >= deadline) assert.fail("Timed out waiting for a condition");
    await delay(20);
  }
}

/** A connection a script holds for as long as its process lives, because the system closes it with
 * the process. A process ID can't show that: Windows soon gives it to another process. */
export async function lifeline(t: TestContext) {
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

export function harness(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "runnel-"));
  const home = join(dir, "home");
  mkdirSync(home, { mode: 0o700 });
  const pkg = join(dir, "package");
  const native = join(pkg, "node_modules", "@napi-rs", "keyring");
  mkdirSync(native, { recursive: true });
  writeFileSync(join(native, "package.json"), JSON.stringify({ type: "module", main: "index.js" }));
  writeFileSync(join(native, "index.js"), keyring);
  for (const path of ["dist", "skills", "package.json"])
    cpSync(join(root, path), join(pkg, path), { recursive: true });
  const cli = join(pkg, "dist", "cli.js");
  const { WSL_DISTRO_NAME: _, PATH, ...inherited } = process.env;
  // No test may reach a real browser, so stand-ins hide every opener Runnel looks for.
  const openers = join(dir, "openers");
  mkdirSync(openers);
  for (const name of ["xdg-open", "open", "rundll32.exe"])
    writeFileSync(
      join(openers, name),
      `#!/bin/sh
printf '%s\\n' "${name} $*" >> "${dir}/opened"
if [ -e "${openers}/fail-${name}" ]; then exit 3; fi
if [ -e "${openers}/stay" ]; then sleep 5; fi
`,
      { mode: 0o755 }
    );
  const env = { ...inherited, PATH: `${openers}${delimiter}${PATH}`, RUNNEL_HOME: home };
  const opened = () =>
    existsSync(join(dir, "opened"))
      ? readFileSync(join(dir, "opened"), "utf8").trim().split("\n")
      : [];
  const file = (name: string) => join(home, name);
  const record = () => JSON.parse(readFileSync(file("server/server.json"), "utf8")) as ServerRecord;
  function start(args: string[], input?: string) {
    const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env, timeout: 25000 });
    let stdout = "",
      stderr = "";
    child.stdout.setEncoding("utf8").on("data", (s) => {
      stdout += s;
    });
    child.stderr.setEncoding("utf8").on("data", (s) => {
      stderr += s;
    });
    child.stdin.on("error", () => {});
    if (input !== undefined) child.stdin.end(input);
    const done = once(child, "close").then(([code]) => ({
      code,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    }));
    return { child, done };
  }
  const run = (...args: string[]) => start(args, "").done;
  async function ok(...args: string[]) {
    const r = await run(...args);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const reply = JSON.parse(r.stdout);
    assert.equal(reply.ok, true);
    return reply.data;
  }
  async function error(code: string, ...args: string[]) {
    const r = await run(...args);
    assert.equal(r.code, 1, r.stdout);
    const reply = JSON.parse(r.stdout);
    assert.equal(reply.error.code, code);
    return reply.error.message as string;
  }
  /** Sends one line to the running server, as the terminal client does. */
  async function send(line: string) {
    const socket = createConnection(record().endpoint);
    socket.write(`${line}\n`);
    let result = "";
    for await (const chunk of socket) result += chunk;
    return JSON.parse(result);
  }
  const request = (operation: string, input: unknown = {}) =>
    send(JSON.stringify({ token: record().token, operation, input }));
  async function link() {
    await ok("connection", "list");
    const url = new URL((await request("ui")).data.url);
    return { origin: url.origin, code: url.hash.slice("#pair=".length) };
  }
  async function pair() {
    const { code, origin } = await link();
    const response = await post(origin, "session", { code });
    assert.equal(response.status, 200);
    const {
      data: { token },
    } = await response.json();
    return {
      origin,
      token,
      code,
      api: (name: string, input: unknown = {}) =>
        post(origin, name, input, token).then((r) => r.json()),
    };
  }
  t.after(async () => {
    rmSync(file("slow"), { force: true });
    if (existsSync(file("server/server.json"))) {
      await run("server", "stop");
      await until(() => !existsSync(file("server/server.json")));
    }
    // Unlike rmSync, this retries on Windows while the stopped server lets go of its lock.
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  });
  return {
    dir,
    pkg,
    cli,
    home,
    env,
    file,
    openers,
    opened,
    record,
    start,
    run,
    ok,
    error,
    send,
    request,
    link,
    pair,
  };
}

export function post(
  origin: string,
  name: string,
  input: unknown,
  token?: string,
  headers: Record<string, string> = {}
) {
  return fetch(`${origin}/api/${name.replaceAll(" ", "/")}`, {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(input),
  });
}
