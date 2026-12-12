import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { WorkerResult } from "../dist/worker-protocol.js";
import { createWorkerSupervisor } from "../dist/worker-supervisor.js";

const entrypoint = new URL("./fixtures/script-child-stub.mjs", import.meta.url);
const run = (env: string, timeoutMs = 0) => ({
  operation: "run",
  env,
  path: join(tmpdir(), "unused.mjs"),
  timeoutMs,
});
function supervisor(t: TestContext, directory = tmpdir(), startupTimeoutMs?: number) {
  const scripts = createWorkerSupervisor(directory, {
    entrypoint,
    shutdownTimeoutMs: 100,
    ...(startupTimeoutMs === undefined ? {} : { startupTimeoutMs }),
  });
  t.after(() => scripts.stop());
  return scripts;
}
const code = (result: WorkerResult) => {
  assert(!result.ok, JSON.stringify(result));
  return result.error.code;
};
const pid = (result: WorkerResult) => {
  assert(result.ok && "value" in result.data, JSON.stringify(result));
  return (result.data.value as { pid: number }).pid;
};
const alive = (id: number) => {
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
};
async function activeChild(scripts: ReturnType<typeof createWorkerSupervisor>) {
  for (let i = 0; i < 400 && !scripts.status().active; i++) await delay(5);
  const { active, pid } = scripts.status();
  assert(active && pid !== undefined);
  return pid;
}

test("one child runs scripts in order; a queued deadline includes its wait", {
  timeout: 15000,
}, async (t) => {
  const scripts = supervisor(t);
  const [first, second] = await Promise.all([
    scripts.execute(run("slow")),
    scripts.execute(run("fast")),
  ]);
  assert.equal(pid(first), pid(second));
  const active = new AbortController();
  const hanging = scripts.execute(run("hang"), active.signal);
  const child = await activeChild(scripts);
  const expired = await scripts.execute(run("fast", 50));
  assert.equal(code(expired), "OperationTimedOut");
  assert(!expired.ok && /waiting in the queue/.test(expired.error.message));
  active.abort();
  assert.equal(code(await hanging), "OperationCancelled");
  assert(!alive(child), "the cancelled child must have exited before the result");
  assert.notEqual(pid(await scripts.execute(run("fast"))), child);
});

test("an active deadline or cancellation keeps other callers' queued scripts and kills a stuck child", {
  timeout: 15000,
}, async (t) => {
  const scripts = supervisor(t);
  const stuck = scripts.execute(run("stuck", 100));
  const child = await activeChild(scripts);
  const queuedSignal = new AbortController();
  const removed = scripts.execute(run("fast"), queuedSignal.signal);
  const survivor = scripts.execute(run("fast"));
  queuedSignal.abort();
  assert.equal(code(await removed), "OperationCancelled");
  assert.equal(code(await stuck), "OperationTimedOut");
  assert(!alive(child));
  assert.notEqual(pid(await survivor), child);
  const completed = new AbortController();
  const replacement = pid(await scripts.execute(run("fast"), completed.signal));
  completed.abort();
  assert.equal(pid(await scripts.execute(run("fast"))), replacement);
});

test("protocol violations, crashes and failed starts fail without replay", {
  timeout: 15000,
}, async (t) => {
  const scripts = supervisor(t);
  assert.equal(code(await scripts.execute(run("invalid"))), "WorkerProtocolError");
  assert.equal(code(await scripts.execute(run("oversized"))), "WorkerProtocolError");
  const crashed = scripts.execute(run("crash"));
  const queued = scripts.execute(run("fast"));
  assert.equal(code(await crashed), "WorkerCrashed");
  assert.equal(code(await queued), "WorkerCrashed");
  assert(pid(await scripts.execute(run("fast"))));
  const silent = supervisor(t, join(tmpdir(), "no-ready"), 50);
  assert.equal(code(await silent.execute(run("fast"))), "WorkerUnavailable");
  const missing = createWorkerSupervisor(tmpdir(), {
    entrypoint: new URL("./fixtures/missing.mjs", import.meta.url),
  });
  t.after(() => missing.stop());
  assert.equal(code(await missing.execute(run("fast"))), "WorkerCrashed");
});

test("invalid requests, a full queue and stop fail before dispatch; stop waits for exit", {
  timeout: 15000,
}, async (t) => {
  const scripts = supervisor(t);
  assert.equal(code(await scripts.execute({ operation: "list" })), "RequestInvalid");
  assert.equal(code(await scripts.execute(run("x".repeat(1024 * 1024)))), "RequestInvalid");
  const active = scripts.execute(run("hang"));
  const child = await activeChild(scripts);
  const queued = Array.from({ length: 32 }, () => scripts.execute(run("fast")));
  assert.equal(code(await scripts.execute(run("fast"))), "QueueFull");
  await scripts.stop();
  assert(!alive(child));
  assert.equal(code(await active), "WorkerStopped");
  assert((await Promise.all(queued)).every((result) => code(result) === "WorkerStopped"));
  assert.equal(code(await scripts.execute(run("fast"))), "WorkerStopped");
  await scripts.reset();
  assert.deepEqual(scripts.status(), {
    state: "stopped",
    pid: undefined,
    active: false,
    queued: 0,
  });
});

test("reset fences a late result and the next script starts a new child", {
  timeout: 15000,
}, async (t) => {
  const scripts = supervisor(t);
  const late = scripts.execute(run("late"));
  const child = await activeChild(scripts);
  await scripts.reset();
  assert.equal(code(await late), "WorkerRestarted");
  assert(!alive(child));
  assert.notEqual(pid(await scripts.execute(run("fast"))), child);
});
