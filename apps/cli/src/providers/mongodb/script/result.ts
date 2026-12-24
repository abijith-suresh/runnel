import { BSON } from "mongodb";
import type { Format, Json } from "../../../protocol.ts";
import { isRawJson } from "../../../shared/json.ts";
import { encoded, snapshot } from "../../result.ts";
import { encode as encodeDocument } from "../output.ts";

// EJSON silently flattens unsupported classes and can infer an inexact Int64 from a double.
function scalar(value: unknown) {
  if (typeof value === "number")
    return Number.isInteger(value) && !Number.isSafeInteger(value) ? new BSON.Double(value) : value;
  if (Buffer.isBuffer(value)) return new BSON.Binary(value);
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : undefined;
  if (value instanceof RegExp || value instanceof BSON.BSONValue) return value;
  // An SQL database's number that no JavaScript number holds. EJSON has no name for it.
  if (isRawJson(value)) throw new Error();
}

export const encode = (value: unknown, format: Format): Json =>
  encoded(() => {
    const { result } = encodeDocument({ result: snapshot(value ?? null, scalar) }, format);
    return result;
  });
