import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execOrRun, isTruthyEnv } from "./check-lock.mjs";

const LOCAL_TSC_CAP = 4;
const tscBinary = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));

/** Build `tsc` arguments, capping local checker/builder threads without changing CI. */
export function buildTscArgs(args, env = process.env, parallelism = availableParallelism()) {
  if (isTruthyEnv(env.CI)) return [...args];
  const cap = String(Math.min(LOCAL_TSC_CAP, Math.max(1, parallelism)));
  const extra = [];
  const hasCheckers = args.some((arg) => arg === "--checkers" || arg.startsWith("--checkers="));
  const hasSingleThreaded = args.includes("--singleThreaded");
  if (!hasCheckers && !hasSingleThreaded) {
    extra.push("--checkers", cap);
  }
  const isBuild = args.includes("--build") || args.includes("-b");
  const hasBuilders = args.some((arg) => arg === "--builders" || arg.startsWith("--builders="));
  if (isBuild && !hasBuilders && !hasSingleThreaded) {
    extra.push("--builders", cap);
  }
  return [...args, ...extra];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(
    await execOrRun(process.execPath, [tscBinary, ...buildTscArgs(process.argv.slice(2))])
  );
}
