import { types } from "node:util";
import { BSON } from "mongodb";
import { type Format, type Json, LIMITS, RunnelError } from "../../../protocol.ts";
import { encode as encodeDocument } from "../output.ts";

function invalid(): never {
  throw new RunnelError("ResultInvalid");
}

// EJSON silently flattens unsupported classes and can infer an inexact Int64 from a double.
function snapshot(value: unknown, seen: Set<object>): unknown {
  if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value))
    return new BSON.Double(value);
  if (value === null || ["number", "string", "boolean"].includes(typeof value)) return value;
  if (typeof value !== "object" || types.isProxy(value) || seen.has(value)) invalid();
  if (Buffer.isBuffer(value)) return new BSON.Binary(value);
  if (value instanceof Date && !Number.isFinite(value.getTime())) invalid();
  if (value instanceof Date || value instanceof RegExp || value instanceof BSON.BSONValue)
    return value;
  const array = Array.isArray(value);
  if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  seen.add(value);
  const read = (key: string) => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !("value" in field)) invalid();
    return snapshot(field.value, seen);
  };
  if (array && value.length > LIMITS.resultBytes) throw new RunnelError("ResultTooLarge");
  const copy = array
    ? Array.from({ length: value.length }, (_, i) => read(String(i)))
    : Object.fromEntries(Object.keys(value).map((key) => [key, read(key)]));
  seen.delete(value);
  return copy;
}

export function encode(value: unknown, format: Format): Json {
  try {
    const { result } = encodeDocument({ result: snapshot(value ?? null, new Set()) }, format);
    if (result === undefined) invalid();
    if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.resultBytes)
      throw new RunnelError("ResultTooLarge");
    return result;
  } catch (error) {
    if (error instanceof RunnelError) throw error;
    invalid();
  }
}
