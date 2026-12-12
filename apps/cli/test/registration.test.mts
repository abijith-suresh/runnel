import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { readCatalog } from "../dist/catalog.js";
import { registerConnection } from "../dist/registration.js";
import { credentialStore } from "../dist/secrets.js";
import { PromptError, terminalPrompt } from "../dist/setup-prompt.js";

const uri = "mongodb://synthetic:private@example.invalid/accounts";

const terminal = () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(value: boolean) {
      this.isRaw = value;
      return this;
    },
  });
  let written = "";
  const output = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        written += chunk.toString();
        done();
      },
    }),
    { isTTY: true }
  );
  return { input, output, written: () => written };
};

test("hidden terminal input suppresses typed characters, supports editing, and restores raw mode", async () => {
  const io = terminal();
  const prompt = terminalPrompt(io.input, io.output);
  const answer = prompt.ask("URI", { hidden: true });
  io.input.write("secret-valuX");
  io.input.write("\u007f");
  io.input.write("e\r");
  assert.equal(await answer, "secret-value");
  assert.equal(io.written(), "URI: \n");
  assert.equal(io.input.isRaw, false);
  const named = prompt.ask("Name", { defaultValue: "primary" });
  io.input.write("\r");
  assert.equal(await named, "primary");
});

test("terminal cancellation, EOF and oversized input restore raw mode without hidden echo", async () => {
  for (const value of ["\u0003", "\u0004", "x".repeat(16385)]) {
    const io = terminal();
    const answer = terminalPrompt(io.input, io.output).ask("URI", { hidden: true });
    io.input.write(value);
    await assert.rejects(answer, (error: unknown) => error instanceof PromptError);
    assert.equal(io.input.isRaw, false);
    assert.equal(io.written(), "URI: \n");
  }
});

test("terminal stream errors reject safely and restore raw mode without revealing input", async () => {
  for (const source of ["input", "output"] as const) {
    const io = terminal();
    const answer = terminalPrompt(io.input, io.output).ask("URI", { hidden: true });
    io.input.write("synthetic-secret");
    io[source].emit("error", new Error("synthetic-secret-bearing-error"));
    await assert.rejects(
      answer,
      (error: unknown) => error instanceof PromptError && error.code === "PromptCancelled"
    );
    assert.equal(io.input.isRaw, false);
    assert.equal(io.written(), "URI: \n");
  }
});

test("prompt progress aborts its action on Ctrl+C", async () => {
  const io = terminal();
  let aborted = false;
  const running = terminalPrompt(io.input, io.output).progress("Checking connection…", (signal) => {
    signal.addEventListener("abort", () => {
      aborted = true;
    });
    return new Promise<string>(() => {});
  });
  process.emit("SIGINT");
  await assert.rejects(
    running,
    (error: unknown) => error instanceof PromptError && error.code === "PromptCancelled"
  );
  assert.equal(aborted, true);
});

test("add refuses piped input without creating any configuration", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "runnel-setup-cli-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const home = join(parent, "absent");
  const executable = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [executable, "add", "local"], {
    env: { ...process.env, RUNNEL_HOME: home },
    input: uri,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.equal(JSON.parse(result.stdout).error.code, "PromptTerminalRequired");
  assert(!result.stdout.includes(uri));
  assert(!existsSync(home));
});

test("concurrent registration keeps one credential for the winning connection", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const directory = await mkdtemp(join(tmpdir(), "runnel-register-race-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const entries = new Map<string, string>();
  const gate = Promise.withResolvers<void>();
  const secrets = credentialStore(async (id) => ({
    async setPassword(password) {
      entries.set(id, password);
      if (entries.size === 2) gate.resolve();
      await gate.promise;
    },
    getPassword: async () => entries.get(id),
    deleteCredential: async () => entries.delete(id),
  }));
  const attempt = (value: string) =>
    Effect.runPromise(
      registerConnection(
        directory,
        { env: "work", connection: "primary", uri: value },
        secrets
      ).pipe(Effect.result)
    );
  const other = "mongodb://fixture:alternate@other.invalid/reports";
  const results = await Promise.all([attempt(uri), attempt(other)]);
  assert.equal(results.filter(Result.isSuccess).length, 1);
  const rejected = results.find(Result.isFailure);
  assert.equal(rejected?.failure.code, "ConnectionNameConflict");
  const catalog = await Effect.runPromise(readCatalog(directory));
  const connection = catalog.environments["work"]?.connections["primary"];
  assert(connection);
  assert.equal(entries.size, 1);
  assert.equal(
    await Effect.runPromise(secrets.read(connection.secretRef)),
    Result.isSuccess(results[0]!) ? uri : other
  );
});
