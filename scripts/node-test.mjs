import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execOrRun, isTruthyEnv } from "./check-lock.mjs";

const LOCAL_CONCURRENCY_CAP = 4;

/** Build `node --test` arguments, capping local file concurrency without changing CI. */
export function buildNodeTestArgs(args, env = process.env, parallelism = availableParallelism()) {
  const hasConcurrency = args.some(
    (arg) => arg === "--test-concurrency" || arg.startsWith("--test-concurrency=")
  );
  if (isTruthyEnv(env.CI) || hasConcurrency) {
    return ["--test", ...args];
  }
  const cap = Math.min(LOCAL_CONCURRENCY_CAP, Math.max(1, parallelism));
  return ["--test", `--test-concurrency=${cap}`, ...args];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(await execOrRun(process.execPath, buildNodeTestArgs(process.argv.slice(2))));
}
