import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import * as S from "effect/Schema";
import { ERRORS, type ErrorCode, type HistoryEntry } from "../protocol.ts";
import { checkFile, noFollow, readText, replace } from "../shared/files.ts";
import { runtime } from "../shared/runtime.ts";
import { name, timestamp } from "./catalog.ts";

const decode = S.decodeUnknownSync(
  S.Struct({
    timestamp,
    durationMs: S.Number.check(S.isInt(), S.isGreaterThanOrEqualTo(0)),
    operation: S.Literals([
      "databases",
      "collections",
      "describe",
      "find",
      "count",
      "aggregate",
      "tables",
      "query",
      "run",
    ]),
    env: S.optionalKey(name),
    connection: S.optionalKey(name),
    error: S.optionalKey(S.Literals(Object.keys(ERRORS) as ErrorCode[])),
  }),
  { onExcessProperty: "error" }
);

export function history(limit: number) {
  const path = join(runtime().home, "history.jsonl");
  const entries: HistoryEntry[] = [];
  let lines = 0;
  let writes = Promise.resolve();
  try {
    for (const line of readText(path).split("\n")) {
      if (!line) continue;
      lines++;
      try {
        entries.push(decode(JSON.parse(line)));
      } catch {}
    }
    entries.splice(0, entries.length - limit);
  } catch {}
  return {
    latest: (limit: number) => entries.slice(-limit).reverse(),
    flush: () => writes,
    append(entry: HistoryEntry, limit: number) {
      entries.push(entry);
      if (entries.length > limit) entries.splice(0, entries.length - limit);
      const compact = ++lines > 2 * limit;
      if (compact) lines = entries.length;
      const text = compact
        ? entries.map((e) => JSON.stringify(e)).join("\n")
        : JSON.stringify(entry);
      writes = writes
        .then(async () => {
          if (compact) return replace(path, `${text}\n`);
          const file = await open(
            path,
            noFollow | constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY,
            0o600
          );
          try {
            checkFile(await file.stat());
            await file.writeFile(`${text}\n`);
          } finally {
            await file.close();
          }
        })
        .catch(() => {});
    },
  };
}
