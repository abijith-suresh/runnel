import { BSON, type Document, type Sort } from "mongodb";
import { RunnelError } from "../../protocol.ts";

function invalid(): never {
  throw new RunnelError("InputInvalid");
}

function object(value: unknown): value is Document {
  return (
    value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
  );
}

function exact(value: unknown, ...keys: string[]): value is Document {
  return (
    object(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function text(value: unknown) {
  return typeof value === "string" ? value : invalid();
}

function long(value: unknown) {
  const digits = text(value);
  if (!/^[+-]?\d+$/.test(digits)) invalid();
  const integer = BigInt(digits);
  if (BigInt.asIntN(64, integer) !== integer) invalid();
  return BSON.Long.fromBigInt(integer);
}

function date(value: unknown) {
  if (exact(value, "$numberLong")) {
    const { $numberLong } = value;
    const result = new Date(long($numberLong).toNumber());
    return Number.isFinite(result.getTime()) ? result : invalid();
  }
  const iso = text(value);
  // Date.parse normalizes February 30 and 24:00 instead of rejecting them.
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      iso
    );
  if (!match || !Number.isFinite(Date.parse(iso))) invalid();
  const last = new Date(0);
  last.setUTCFullYear(Number(match[1]), Number(match[2]), 0);
  if (Number(match[3]) > last.getUTCDate()) invalid();
  return new Date(iso);
}

function uint32(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff
    ? value
    : invalid();
}

// The driver's legacy EJSON parser consumes $regex and silently drops sibling predicates.
// Decode only exact wrappers, including inside $scope. Leave query operators alone.
const wrappers = new Set([
  "$oid",
  "$uuid",
  "$symbol",
  "$numberInt",
  "$numberLong",
  "$numberDouble",
  "$numberDecimal",
  "$binary",
  "$timestamp",
  "$date",
  "$code",
  "$scope",
  "$regularExpression",
  "$minKey",
  "$maxKey",
  "$undefined",
  "$dbPointer",
]);

function decode(value: unknown): unknown {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid();
    if (!Number.isInteger(value) || Object.is(value, -0)) return new BSON.Double(value);
    if (!Number.isSafeInteger(value)) invalid();
    return value >= -2147483648 && value <= 2147483647
      ? new BSON.Int32(value)
      : BSON.Long.fromNumber(value);
  }
  if (Array.isArray(value)) return value.map(decode);
  if (!object(value)) return value;
  const keys = Object.keys(value);
  if (keys.some((key) => key.includes("\0"))) invalid();
  const key = keys.find((key) => wrappers.has(key));
  if (!key) {
    for (const name of keys) value[name] = decode(value[name]);
    return value;
  }
  if (exact(value, "$code", "$scope")) {
    const { $code, $scope } = value;
    const scope = decode($scope);
    return object(scope) ? new BSON.Code(text($code), scope) : invalid();
  }
  if (keys.length !== 1) invalid();
  const item: unknown = value[key];
  switch (key) {
    case "$numberInt":
      return BSON.Int32.fromString(text(item));
    case "$numberLong":
      return long(item);
    case "$numberDouble":
      return BSON.Double.fromString(text(item));
    case "$numberDecimal":
      return BSON.Decimal128.fromString(text(item));
    case "$date":
      return date(item);
    case "$oid":
      return new BSON.ObjectId(text(item));
    case "$uuid":
      return new BSON.UUID(text(item));
    case "$symbol":
      return new BSON.BSONSymbol(text(item));
    case "$code":
      return new BSON.Code(text(item));
    case "$minKey":
      return item === 1 ? new BSON.MinKey() : invalid();
    case "$maxKey":
      return item === 1 ? new BSON.MaxKey() : invalid();
    case "$undefined":
      return item === true ? null : invalid();
    case "$binary": {
      if (!exact(item, "base64", "subType")) invalid();
      const { base64, subType } = item;
      const bytes = Buffer.from(text(base64), "base64");
      if (bytes.toString("base64") !== base64 || !/^[a-f\d]{1,2}$/i.test(text(subType))) invalid();
      const type = Number.parseInt(subType, 16);
      return type === 4 ? new BSON.UUID(bytes) : new BSON.Binary(bytes, type);
    }
    case "$regularExpression": {
      if (!exact(item, "pattern", "options")) invalid();
      const { pattern, options } = item;
      return new BSON.BSONRegExp(text(pattern), text(options));
    }
    case "$timestamp": {
      if (!exact(item, "t", "i")) invalid();
      const { t, i } = item;
      return new BSON.Timestamp({ t: uint32(t), i: uint32(i) });
    }
    case "$dbPointer": {
      if (!exact(item, "$ref", "$id")) invalid();
      const { $ref, $id } = item;
      if (!exact($id, "$oid")) invalid();
      const { $oid } = $id;
      return new BSON.DBRef(text($ref), new BSON.ObjectId(text($oid)));
    }
    default:
      invalid();
  }
}

function parse(input: string) {
  try {
    return decode(JSON.parse(input));
  } catch {
    invalid();
  }
}

export function filter(input = "{}"): Document {
  const value = parse(input);
  return object(value) ? value : invalid();
}

export function sort(input: string): Sort {
  const directions = filter(input);
  for (const [field, value] of Object.entries(directions)) {
    if (
      !(value instanceof BSON.Int32 || value instanceof BSON.Double) ||
      Math.abs(value.value) !== 1
    )
      invalid();
    directions[field] = value.value;
  }
  return directions;
}

export function pipeline(input: string): Document[] {
  const stages = parse(input);
  if (
    !Array.isArray(stages) ||
    !stages.every(
      (stage) =>
        object(stage) && Object.keys(stage).length === 1 && Object.keys(stage)[0]?.startsWith("$")
    )
  )
    invalid();
  return stages;
}
