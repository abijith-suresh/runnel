import { type Json, LIMITS, type Rows, RunnelError } from "../../protocol.ts";
import { parseExact } from "../../shared/json.ts";

/** The values for a statement's placeholders. */
export function parameters(text = "[]"): readonly Json[] {
  try {
    const values = parseExact(text);
    if (Array.isArray(values)) return values;
  } catch {}
  throw new RunnelError(
    "InputInvalid",
    "--params takes a JSON array with one value for each placeholder."
  );
}

/**
 * Keeps the rows that fit. `rows` may hold one more than `limit`, which shows that there are more.
 * `cut` says that the provider already left some out for their size.
 */
export function fit(
  rows: Iterable<readonly Json[]>,
  limit: number,
  cut = false
): Pick<Rows, "rows" | "truncated"> {
  const kept: (readonly Json[])[] = [];
  let bytes = 2;
  for (const row of rows) {
    if (kept.length === limit) return { rows: kept, truncated: "rows" };
    bytes += Buffer.byteLength(JSON.stringify(row)) + (kept.length ? 1 : 0);
    if (bytes > LIMITS.resultBytes) return { rows: kept, truncated: "bytes" };
    kept.push(row);
  }
  return { rows: kept, truncated: cut && (kept.length === limit ? "rows" : "bytes") };
}
