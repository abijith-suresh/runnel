import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  const { stdout: overview } = await h.run("help");
  for (const title of ["Query data", "Connections", "Settings", "Runnel itself"])
    assert(overview.includes(`\n${title}\n`));
  const replace = (await h.run("help", "connection", "replace")).stdout;
  assert.match(replace, /connection replace <name> -e <env> .*hidden prompt/);
  assert.match(replace, /Example +runnel connection replace reports -e work/);
  assert.match((await h.run("config", "set", "--help")).stdout, /idle-timeout .*30s/);
  assert.match(
    (await h.run("help", "run")).stdout,
    /--args-file.*[\s\S]+--timeout.*[\s\S]+Example +runnel run/
  );
  assert.match((await h.run("help", "export")).stdout, /--output.*[\s\S]+Example +runnel export/);
  assert.match((await h.run("export", "items")).stderr, /--output/);
  assert.match((await h.run("connection", "replace", "db")).stderr, /--env/);
  assert.match((await h.run("find", "items", "--limit")).stderr, /--limit/);
  assert.match((await h.run("run")).stderr, /<path>/);
  assert.match((await h.run("connection", "rename", "a", "-e", "b")).stderr, /<new-name>/);
  assert.match((await h.run("connection")).stderr, /list, add, replace, rename, remove/);
  assert.match((await h.run("config")).stderr, /list, get, set/);
  assert.match((await h.run("config", "get", "color")).stderr, /theme, history, history-limit/);
  for (const [key, ...values] of [
    ["theme", "blue", ""],
    ["history", "yes"],
    ["history-limit", "9", "1001", "1e2"],
    ["script-timeout", "5", "2m30s", "597h"],
  ] as const)
    for (const value of values) {
      const { code, stdout, stderr } = await h.run("config", "set", key, value);
      assert.equal(code, 1);
      assert(!stdout && stderr);
    }
  for (const gone of [
    ["ls"],
    ["list"],
    ["add", "work"],
    ["settings"],
    ["connection", "rotate", "a", "-e", "b"],
    ["connection", "test", "a", "-e", "b"],
    ["ui", "--open"],
  ]) {
    const { code, stdout, stderr } = await h.run(...gone);
    assert.equal(code, 1);
    assert(!stdout && /Unknown|Choose/.test(stderr));
  }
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
    ["connection", "list", `--${pasted}`],
    ["connection", "replace", "c"],
    ["aggregate", "c"],
    ["server", "stop", "--force"],
    ["connection", "add", "x", pasted],
    ["config", "set", "history", pasted],
    ["config", "set", pasted, "true"],
    ["config", "get", pasted],
    ["count", "c", "--filter", "{}", "--filter-file", pasted],
    ["find", "c", "--filter-file", "-", "--projection-file", "-"],
    ["collections", "-e", "x", "--env", pasted],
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
    JSON.parse((await h.start(["connection", "add", "db", "-e", "work"], pasted).done).stdout).error
      .code,
    "TerminalRequired"
  );
  await h.error("EnvironmentNotFound", "connection", "replace", "db", "-e", "work");
  await h.error("InputInvalid", "run", "missing.mjs", "--args", '{"nested":[9007199254740993]}');
});

/** Runs a command in a real terminal and answers its first prompt. */
async function terminal(h: ReturnType<typeof harness>, args: string, answer?: string) {
  const child = spawn("script", ["-qefc", `exec "$NODE_BIN" "$CLI" ${args}`, "/dev/null"], {
    env: { ...h.env, NODE_BIN: process.execPath, CLI: h.cli },
    timeout: 8000,
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    if (answer && output.includes("(hidden)")) {
      child.stdin.write(answer);
      answer = undefined;
    }
  });
  const [status] = await once(child, "close");
  return { status, output };
}

test("real terminal prompt suppresses echo and Ctrl-C cancels", {
  skip: process.platform !== "linux",
}, async (t) => {
  const h = harness(t);
  const mongo = await mongod(t);
  async function add(args: string, answer: string) {
    const result = await terminal(h, `connection add ${args}`, answer);
    assert.match(result.output, /\(hidden\)/);
    assert(!result.output.includes("do-not-print"));
    return result;
  }
  // The stand-in refuses every sign-in.
  const refused = await add("db -e work", `${mongo.uri.replace("//", "//u:do-not-print@")}\r`);
  assert.equal(refused.status, 1);
  assert.match(refused.output, /"AuthenticationFailed".*Nothing was saved\. Use --offline/);
  assert(!existsSync(h.file("catalog.json")) && !existsSync(h.file("keyring.json")));
  const result = await add("db -e work --offline", `${pasted}\r`);
  assert.equal(result.status, 0);
  assert.match(
    result.output,
    /"env":"work","connection":"db","provider":"mongodb","databases":null/
  );
  const checked = await add("checked -e work", `${mongo.uri}\r`);
  assert.match(checked.output, /"connection":"checked".*"databases":\["shop"\]/);
  await h.error("NameTaken", "connection", "add", "db", "-e", "work");
  assert.equal((await add("db -e other", "\x03")).status, 130);
  assert.equal((await h.ok("connection", "list")).environments.length, 1);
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
    databases: ["shop", "not\nallowed", "x".repeat(129)],
    documents: [{ name: "a" }, { name: "b" }],
    onCommand: ({ find, filter }) => {
      if (find && filter.race) writeFileSync(join(h.dir, "race.json"), "winner");
      return undefined;
    },
  });
  const { api } = await h.pair();
  assert((await api("connection add", { env: "a", connection: "b", uri: m.uri })).ok);
  assert.deepEqual((await h.ok("databases")).databases, ["shop"]);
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

test("replacing checks before committing and refuses a credential replaced during the check", async (t) => {
  const h = harness(t);
  const gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  const slow = await mongod(t, {
    onCommand: async (command) => {
      if ("listDatabases" in command) await gate.promise;
      return undefined;
    },
  });
  const next = await mongod(t, { databases: ["new", "not\nallowed"] });
  const limited = await mongod(t, {
    onCommand: (command) => ("listDatabases" in command ? { ok: 0, code: 13 } : undefined),
  });
  const { api } = await h.pair();
  const pair = { env: "work", connection: "one" };
  assert((await api("connection add", { ...pair, uri: next.uri })).ok);
  const replace = (uri: string) => api("connection replace", { ...pair, uri });
  const pending = replace(slow.uri);
  await slow.waitFor("listDatabases");
  assert((await replace(next.uri)).ok);
  gate.resolve();
  assert.equal((await pending).error.code, "ConnectionChanged");
  assert((await replace(limited.uri)).ok);
  const listing = await h.ok("connection", "list");
  assert.equal(listing.environments[0].connections[0].databases, null);
  assert.deepEqual(Object.values(JSON.parse(readFileSync(h.file("keyring.json"), "utf8"))), [
    limited.uri,
  ]);
});

test("adding connects first, and saves nothing unless it worked or was asked not to", async (t) => {
  const h = harness(t);
  const databases = ["shop", "admin"];
  const m = await mongod(t, { databases });
  const { api } = await h.pair();
  const input = { env: "work", connection: "one", uri: m.uri };
  const secret = m.uri.replace("//", "//someone:do-not-print@");
  const refused = await api("connection add", { ...input, uri: secret });
  assert.equal(refused.error.code, "AuthenticationFailed");
  assert(!JSON.stringify(refused).includes("do-not-print"));
  assert(!existsSync(h.file("catalog.json")) && !existsSync(h.file("keyring.json")));
  assert.deepEqual((await api("connection add", input)).data, {
    env: "work",
    connection: "one",
    provider: "mongodb",
    databases: ["admin", "shop"],
  });
  const asked = m.commands.length;
  assert.equal((await api("connection add", input)).error.code, "NameTaken");
  const offline = await api("connection add", { ...input, connection: "two", offline: true });
  assert.equal(offline.data.databases, null);
  assert.equal(m.commands.length, asked);
  assert.deepEqual(await h.ok("connection", "list"), {
    environments: [
      {
        name: "work",
        connections: [
          { name: "one", provider: "mongodb", databases: ["admin", "shop"] },
          { name: "two", provider: "mongodb", databases: null },
        ],
      },
    ],
  });
  await h.ok("connection", "rename", "two", "three", "-e", "work");
  assert.deepEqual(await h.ok("environment", "rename", "work", "office"), { env: "office" });
  await h.error("ConnectionNotFound", "databases", "-e", "office", "-c", "two");
  await h.ok("connection", "remove", "three", "-e", "office");
});

test("databases load themselves, once, and only when a stored name does not answer", async (t) => {
  const h = harness(t);
  const databases = ["shop", "admin"];
  let denied = false;
  const m = await mongod(t, {
    databases,
    onCommand: (command) =>
      denied && "listDatabases" in command ? { ok: 0, code: 13, errmsg: "private" } : undefined,
  });
  const asked = () => m.commands.filter((command) => "listDatabases" in command).length;
  const { api } = await h.pair();
  const pair = { env: "work", connection: "one" };
  assert((await api("connection add", { ...pair, uri: m.uri, offline: true })).ok);
  assert.equal((await h.ok("count", "items")).db, "shop");
  assert.equal((await h.ok("count", "items", "-d", "admin")).db, "admin");
  assert.equal(asked(), 1);
  databases.push("reports");
  assert.equal((await h.ok("collections", "-d", "reports")).db, "reports");
  assert.equal(asked(), 2);
  const required = await h.error("DatabaseRequired", "collections");
  assert.match(required, /Databases: "reports", "shop"\.$/);
  assert.equal(asked(), 2);
  const missing = await h.error("DatabaseNotFound", "collections", "-d", "unlisted");
  assert.match(missing, /Databases: "admin", "reports", "shop"\.$/);
  assert(!missing.includes("unlisted"));
  assert.equal(await h.error("DatabaseNotFound", "collections", "-d", "a.b"), missing);
  const pasted = await h.error("InputInvalid", "collections", "-d", `x ${m.uri}`);
  assert.equal(pasted, ERRORS.InputInvalid);
  assert.equal(asked(), 4);
  databases.pop();
  assert.deepEqual(await h.ok("databases"), {
    ...pair,
    databases: ["admin", "shop"],
    truncated: false,
  });
  const [latest] = (await h.ok("history")).entries;
  assert.equal(latest.operation, "databases");
  assert.equal(latest.connection, "one");

  denied = true;
  assert((await api("connection replace", { ...pair, uri: `${m.uri}&appName=limited` })).ok);
  assert.equal((await h.ok("collections", "-d", "guessed")).db, "guessed");
  assert.equal((await h.ok("collections", "-d", "a:b")).db, "a:b");
  // MongoDB can't have these, and there is no list to say so.
  for (const db of ["a.b", "a b", "a/b", "é".repeat(32)])
    assert.equal(await h.error("InputInvalid", "find", "items", "-d", db), ERRORS.InputInvalid);
  assert.match(await h.error("DatabaseRequired", "collections"), /can't list/);
  await h.error("PermissionDenied", "databases");
});

test("config lists, gets and sets each setting, and applies it at once", async (t) => {
  const h = harness(t);
  const m = await mongod(t);
  const initial = {
    theme: "system",
    history: true,
    "history-limit": 1000,
    "script-timeout": "5m",
    "idle-timeout": "30m",
    "pool-idle-timeout": "5m",
  };
  assert.deepEqual(await h.ok("config", "list"), initial);
  const { pid } = h.record();
  for (const [key, text, value = text] of [
    ["theme", "dark"],
    ["history", "false", false],
    ["history-limit", "10", 10],
    ["script-timeout", "0"],
    ["script-timeout", "90m"],
    ["script-timeout", "120s", "2m"],
    ["idle-timeout", "1500ms"],
    ["idle-timeout", "2h"],
  ] as const) {
    assert.deepEqual(await h.ok("config", "set", key, text), { [key]: value });
    assert.deepEqual(await h.ok("config", "get", key), { [key]: value });
  }
  const { api } = await h.pair();
  assert((await api("connection add", { env: "a", connection: "b", uri: m.uri })).ok);
  await h.ok("count", "items");
  assert.deepEqual((await h.ok("history")).entries, []);
  // An unused client open since before the change closes too.
  const closed = m.waitFor("endSessions");
  await h.ok("config", "set", "pool-idle-timeout", "1ms");
  await closed;
  assert.equal(h.record().pid, pid);
});

test("ui opens the link and shows it only when asked to in a terminal", {
  skip: process.platform === "win32",
}, async (t) => {
  const h = harness(t);
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const private_ = /#pair=|127\.0\.0\.1|[a-f0-9]{64}/;
  const quiet = (result: { stdout: string; stderr: string }) => {
    assert.doesNotMatch(result.stdout + result.stderr, private_);
    const log = h.file("server/server.log");
    if (existsSync(log)) assert.doesNotMatch(readFileSync(log, "utf8"), private_);
  };
  const opened = await h.run("ui");
  assert.deepEqual(opened, { code: 0, stdout: "Opened Runnel in your browser.", stderr: "" });
  quiet(opened);
  const [line = ""] = h.opened();
  assert.match(line, new RegExp(`^${opener} http://127\\.0\\.0\\.1:\\d+/#pair=[a-f0-9]{64}$`));
  writeFileSync(join(h.openers, "stay"), "");
  assert.equal((await h.run("ui")).code, 0);

  writeFileSync(join(h.openers, `fail-${opener}`), "");
  for (const args of [["ui"], ["ui", "--print"]]) {
    const result = await h.run(...args);
    assert.equal(result.code, 1);
    assert.match(JSON.parse(result.stdout).error.message, /run runnel ui.* in their own terminal/);
    quiet(result);
  }
  if (process.platform !== "linux") return;
  const count = h.opened().length;
  // An agent can run in a terminal too, so a browser that won't open doesn't show the link.
  const failed = await terminal(h, "ui");
  assert.equal(failed.status, 1);
  assert.match(failed.output, /run runnel ui --print in their own terminal/);
  assert.doesNotMatch(failed.output, private_);
  const printed = await terminal(h, "ui --print");
  assert.equal(printed.status, 0);
  assert.match(printed.output, /within 5 minutes\. It works once\.\r?\nhttp:\/\/127.*#pair=/);
  assert.equal(h.opened().length, count + 1);

  // WSL without xdg-open. Nothing else is on the path, so nothing real can open.
  rmSync(join(h.openers, "xdg-open"));
  Object.assign(h.env, { PATH: h.openers });
  assert.equal((await h.run("ui")).code, 1);
  rmSync(join(h.openers, "stay"));
  Object.assign(h.env, { WSL_DISTRO_NAME: "Ubuntu" });
  assert.equal((await h.run("ui")).code, 0);
  assert.match(h.opened().at(-1) ?? "", /^rundll32\.exe url\.dll,FileProtocolHandler http.*#pair=/);
});
