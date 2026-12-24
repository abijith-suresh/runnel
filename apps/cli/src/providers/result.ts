import { types } from "node:util";
import { type Json, LIMITS, RunnelError } from "../protocol.ts";

function invalid(): never {
  throw new RunnelError("ResultInvalid");
}

/**
 * Copies what a script returned and refuses what would silently change on its way to JSON. `scalar`
 * converts one value, or returns undefined for one it doesn't know. No getter or proxy runs.
 */
export function snapshot(
  value: unknown,
  scalar: (value: unknown) => unknown,
  seen = new Set<object>()
): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (types.isProxy(value)) invalid();
  const known = scalar(value);
  if (known !== undefined) return known;
  if (typeof value !== "object" || seen.has(value)) invalid();
  const array = Array.isArray(value);
  if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  seen.add(value);
  const read = (key: string) => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !("value" in field)) invalid();
    return snapshot(field.value, scalar, seen);
  };
  if (array && value.length > LIMITS.resultBytes) throw new RunnelError("ResultTooLarge");
  const copy = array
    ? Array.from({ length: value.length }, (_, i) => read(String(i)))
    : Object.fromEntries(Object.keys(value).map((key) => [key, read(key)]));
  seen.delete(value);
  return copy;
}

/** The result of `make`, when it is JSON that fits. */
export function encoded(make: () => Json | undefined): Json {
  try {
    const result = make();
    if (result === undefined) invalid();
    if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.resultBytes)
      throw new RunnelError("ResultTooLarge");
    return result;
  } catch (error) {
    if (error instanceof RunnelError) throw error;
    invalid();
  }
}
