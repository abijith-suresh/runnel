import { types } from "node:util";
import { prepareValue } from "pg/lib/utils.js";
import { RunnelError } from "../../../protocol.ts";
import { negativeZero, parseExact } from "../../../shared/json.ts";
import { jsonParameter } from "../values.ts";

function refuse(name: string): never {
  throw new RunnelError(
    "InputInvalid",
    `A parameter has a value that JSON can't hold exactly: ${name}. Convert it first.`
  );
}

/** Values from MongoDB. A script can have them from any version of its library. */
type Bson = { value(): Uint8Array; valueOf(): unknown; sub_type?: number };
const bsonType = (value: unknown) =>
  (value as { _bsontype?: string } | null | undefined)?._bsontype;

/** Bytes, or the text of a UUID, which can also be a plain `Binary`. */
function binary(value: Bson) {
  const bytes = Buffer.from(value.value());
  return value.sub_type === 4 && bytes.length === 16
    ? bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
    : bytes;
}

/** In UTC, because Postgres drops the offset for a `timestamp`. Its years have no sign. */
function instant(date: Date) {
  if (Number.isNaN(date.getTime()))
    throw new RunnelError("InputInvalid", "A parameter is an invalid Date.");
  const year = date.getUTCFullYear();
  const text = date.toISOString();
  const rest = text.slice(text.indexOf("-", 1));
  return year > 0
    ? `${String(year).padStart(4, "0")}${rest}`
    : `${String(1 - year).padStart(4, "0")}${rest} BC`;
}

/** For `JSON.stringify`, which would write null, `{}` or a rounded number for some of these. */
function exactly(this: Record<string, unknown>, key: string, shown: unknown) {
  // `shown` is what the value's own `toJSON` made of it.
  const own = this[key];
  if (Buffer.isBuffer(own)) refuse("Buffer");
  const value = bsonType(own) || types.isDate(own) ? own : shown;
  const type = bsonType(value);
  if (type === "ObjectId") return String(value);
  if (type === "Binary") {
    const text = binary(value as Bson);
    return typeof text === "string" ? text : refuse(type);
  }
  if (type === "Long" || type === "Decimal128") {
    const text = String(value);
    return /\d/.test(text) ? parseExact(text) : refuse(text);
  }
  const plain = type === "Double" || type === "Int32" ? (value as Bson).valueOf() : value;
  if (typeof plain === "number") {
    if (!Number.isFinite(plain)) refuse(String(plain));
    return Object.is(plain, -0) ? negativeZero : plain;
  }
  if (typeof plain === "bigint") return parseExact(String(plain));
  if (type) refuse(type);
  if (typeof plain === "function" || typeof plain === "symbol") refuse(typeof plain);
  // A missing field stays out, but a missing item would become null.
  if (plain === undefined && Array.isArray(this)) refuse("undefined");
  if (types.isDate(plain)) return Number.isNaN(plain.getTime()) ? refuse("invalid Date") : shown;
  const tag = Object.prototype.toString.call(plain).slice(8, -1);
  if (plain && typeof plain === "object" && !/^(Object|Array|String|Number|Boolean)$/.test(tag))
    refuse(tag);
  return plain;
}
const json = (value: unknown) => JSON.stringify(value, exactly);

function single(value: unknown): unknown {
  if (value === null || value === undefined || ArrayBuffer.isView(value)) return value;
  const { toPostgres } = value as { toPostgres?: unknown };
  if (typeof toPostgres === "function") return parameter(toPostgres.call(value, prepareValue));
  if (types.isDate(value)) return instant(value);
  const type = bsonType(value);
  if (type === "Binary") return binary(value as Bson);
  if (/^(ObjectId|Long|Decimal128|Double|Int32|Timestamp)$/.test(String(type)))
    return String(value);
  return /^(object|function|symbol)$/.test(typeof value) ? json(value) : value;
}
const list = (values: unknown[]): unknown[] =>
  values.map((value) => (Array.isArray(value) ? list(value) : single(value)));

/** What to send for a value. `type` is the parameter's, and only matters for an array. */
export const parameter = (value: unknown, type?: number): string | null =>
  Array.isArray(value)
    ? (jsonParameter(value, type, json) ?? prepareValue(list(value)))
    : prepareValue(single(value));
