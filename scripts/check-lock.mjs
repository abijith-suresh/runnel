import { spawnSync } from "node:child_process";
import { constants, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const { CI, RUNNEL_NO_TEST_LOCK, RUNNEL_TEST_LOCKED, npm_execpath } = process.env;
let lock;
if (!CI && !RUNNEL_NO_TEST_LOCK && !RUNNEL_TEST_LOCKED) {
  const path = join(tmpdir(), `runnel-check-${userInfo().username}.sqlite`);
  lock = new DatabaseSync(path);
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    if (error.errcode !== 5) throw error;
    console.error("Waiting for another Runnel check to finish…");
    lock.exec("PRAGMA busy_timeout=3600000; BEGIN EXCLUSIVE");
  }
  process.env.RUNNEL_TEST_LOCKED = "1";
}

const [command, ...args] = process.argv.slice(2);
if (command === "npm") args.unshift(npm_execpath);
const { error, status, signal } = spawnSync(process.execPath, args, { stdio: "inherit" });
lock?.close();
if (error) throw error;
process.exitCode = status ?? 128 + constants.signals[signal];
