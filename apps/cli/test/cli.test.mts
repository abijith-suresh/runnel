import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ERRORS } from "../src/protocol.ts";
import { harness } from "./harness.mts";
import { mongod } from "./mongod.mts";

const pasted = "mongodb://wrong:do-not-print@localhost";
test("help, version, guide, syntax errors and bounded input need no server and never echo values", async (t) => {
  const h = harness(t);
  assert.match((await h.run("--version")).stdout, /^\d+\.\d+\.\d+/);
  assert.match((await h.run("--help")).stdout, /runnel find/);
  const rotate = (await h.run("help", "connection", "rotate")).stdout;
  assert.match(rotate, /hidden prompt/);
  assert.match(rotate, /Example +runnel connection rotate reports -e work/);
  assert.match(
    (await h.run("help", "run")).stdout,
    /--args-file.*[\s\S]+--timeout.*[\s\S]+Example +runnel run/
  );
  assert.match((await h.run("help", "export")).stdout, /--output.*[\s\S]+Example +runnel export/);
  assert.match((await h.run("export", "items")).stderr, /--output/);
  assert.match((await h.run("connection", "rotate", "db")).stderr, /--env/);
  assert.match((await h.run("find", "items", "--limit")).stderr, /--limit/);
  assert.match((await h.run("run")).stderr, /<path>/);
  assert.equal((await h.run("help", "find")).stdout, (await h.run("find", "--help")).stdout);
  assert.match((await h.run("guide")).stdout, /^## Overview/);
  const all = (await h.run("guide", "all")).stdout;
  for (const key of Object.keys(ERRORS)) assert(all.includes(key));
  for (const args of [
    [pasted],
    ["guide", "skill"],
    ["connection", pasted],
    ["help", pasted],
    ["run", "s.mjs", "--args", "{}", "--", pasted],
    ["find", "c", "--limit", pasted],
    ["find", "c", "--skip"],
    ["ls", `--${pasted}`],
    ["connection", "rotate", "c"],
    ["aggregate", "c"],
    ["server", "stop", "--force"],
    ["add", "x", pasted],
    ["settings", "set", "--history-enabled", pasted],
    ["count", "c", "--filter", "{}", "--filter-file", pasted],
    ["find", "c", "--filter-file", "-", "--projection-file", "-"],
    ["list", "-e", "x", "--env", pasted],
  ]) {
    const { code, stdout, stderr } = await h.run(...args);
    assert.equal(code, 1);
    assert(!stdout && stderr && !stderr.includes("do-not-print"));
  }
  await h.error("InputUnavailable", "find", "items", "--filter-file", pasted);
  await h.error("InputInvalid", "run", "file.mjs", "--args", pasted);
  const result = await h.start(["find", "logs", "--filter-file", "-"], "x".repeat(1024 * 1024 + 1))
    .done;
  assert.equal(JSON.parse(result.stdout).error.code, "InputTooLarge");
  assert(!existsSync(h.file("server")));
  assert.equal(
    JSON.parse((await h.start(["add", "work"], pasted).done).stdout).error.code,
    "TerminalRequired"
  );
  await h.error("EnvironmentNotFound", "connection", "rotate", "db", "-e", "work");
  await h.error("InputInvalid", "run", "missing.mjs", "--args", '{"nested":[9007199254740993]}');
});

test("real terminal prompt suppresses echo and Ctrl-C cancels", {
  skip: process.platform !== "linux",
}, async (t) => {
  const h = harness(t);
  async function terminal(env: string, answer: string) {
    const child = spawn("script", ["-qefc", `exec "$NODE_BIN" "$CLI" add ${env}`, "/dev/null"], {
      env: { ...h.env, NODE_BIN: process.execPath, CLI: h.cli },
      timeout: 8000,
    });
    let sent = false,
      output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (!sent && output.includes("(hidden)")) {
        sent = true;
        child.stdin.write(answer);
      }
    });
    const [status] = await once(child, "close");
    assert(sent);
    assert(!output.includes("do-not-print"));
    return { status, output };
  }
  const result = await terminal("work", `${pasted}\r`);
  assert.equal(result.status, 0);
  assert.match(result.output, /"connection":"primary"/);
  await h.error("NameTaken", "add", "work");
  assert.equal((await terminal("other", "\x03")).status, 130);
  assert.equal((await h.ok("ls")).environments.length, 1);
});

test("export checks first and commits private, complete arrays without replacing racing files", async (t) => {
  const h = harness(t);
  const dest = join(h.dir, "existing.json");
  writeFileSync(dest, "first");
  await h.error("OutputExists", "export", "items", "--output", dest);
  if (process.platform !== "win32") {
    symlinkSync("missing", join(h.dir, "link"));
    await h.error("OutputExists", "export", "items", "--output", "link");
  }
  assert(!existsSync(h.file("server")));
  const m = await mongod(t, {
    databases: ["shop", "not.allowed", "x".repeat(70)],
    documents: [{ name: "a" }, { name: "b" }],
    onCommand: ({ find, filter }) => {
      if (find && filter.race) writeFileSync(join(h.dir, "race.json"), "winner");
      return undefined;
    },
  });
  const { api } = await h.pair();
  assert((await api("add", { env: "a", connection: "b", uri: m.uri })).ok);
  const refreshed = await h.ok("ls", "--refresh");
  assert.deepEqual(refreshed.environments[0].connections[0].knownDatabases, ["shop"]);
  const filter = join(h.dir, "filter.json");
  writeFileSync(filter, JSON.stringify({ race: true }));
  await h.error(
    "OutputExists",
    "export",
    "items",
    "--output",
    "race.json",
    "--filter-file",
    filter
  );
  assert.equal(readFileSync(join(h.dir, "race.json"), "utf8"), "winner");
  assert(!readdirSync(h.dir).some((n) => n.endsWith(".tmp")));
  const result = await h.start(
    ["export", "items", "--output", "new.json", "--limit", "1", "--filter-file", "-"],
    "{}"
  ).done;
  const { data } = JSON.parse(result.stdout);
  assert.equal(data.documents, 1);
  assert.equal(data.truncated, "documents");
  assert.equal(data.connection, "b");
  assert.deepEqual(JSON.parse(readFileSync(data.output, "utf8")), [{ name: "a" }]);
  assert.equal(lstatSync(data.output).size, data.bytes);
  if (process.getuid) assert.equal(lstatSync(data.output).mode & 0o077, 0);
  assert.equal((await h.ok("history")).entries[0].operation, "find");
  assert(!m.commands.some((command) => "export" in command));
});

test("rotation checks before committing and refuses a credential replaced during the check", async (t) => {
  const h = harness(t);
  const gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  const slow = await mongod(t, {
    onCommand: async (command) => {
      if ("listDatabases" in command) await gate.promise;
      return undefined;
    },
  });
  const next = await mongod(t, { databases: ["new", "not.allowed"] });
  const limited = await mongod(t, {
    onCommand: (command) => ("listDatabases" in command ? { ok: 0, code: 13 } : undefined),
  });
  const { api } = await h.pair();
  const pair = { env: "work", connection: "one" };
  assert((await api("add", { ...pair, uri: next.uri })).ok);
  const rotate = (uri: string) => api("connection rotate", { ...pair, uri });
  const pending = rotate(slow.uri);
  await slow.waitFor("listDatabases");
  assert((await rotate(next.uri)).ok);
  gate.resolve();
  assert.equal((await pending).error.code, "ConnectionChanged");
  assert((await rotate(limited.uri)).ok);
  const listing = await h.ok("ls");
  assert.deepEqual(listing.environments[0].connections[0].knownDatabases, ["new"]);
  assert.deepEqual(Object.values(JSON.parse(readFileSync(h.file("keyring.json"), "utf8"))), [
    limited.uri,
  ]);
});
