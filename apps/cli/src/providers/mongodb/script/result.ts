import { types } from "node:util";
import { BSON, type Document } from "mongodb";
import { type Format, type Json, LIMITS, RunnelError } from "../../../protocol.ts";
import { encode } from "../output.ts";

function invalid(): never {
  throw new RunnelError("ResultInvalid");
}
function integer(value: unknown, minimum: number, maximum: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum)
    invalid();
  return value;
}
function string(value: unknown) {
  return typeof value === "string" ? value : invalid();
}
function bytes(value: unknown) {
  if (!types.isUint8Array(value)) invalid();
  // Typed array indices cannot be accessors. Avoid user-defined iterators and species.
  const length = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    "byteLength"
  )?.get?.call(value);
  const copy = Buffer.alloc(length);
  copy.set(value);
  return copy;
}

// Never give the EJSON serializer a script object. Read only data descriptors and
// rebuild the BSON values, including the payloads a script could have modified.
function snapshot(item: unknown, seen: Set<object>): unknown {
  if (typeof item === "number" && Number.isInteger(item) && !Number.isSafeInteger(item))
    return new BSON.Double(item);
  if (
    item === null ||
    typeof item === "number" ||
    typeof item === "boolean" ||
    typeof item === "string"
  )
    return item;
  if (typeof item !== "object" || types.isProxy(item) || seen.has(item)) invalid();
  if (types.isUint8Array(item) && Buffer.isBuffer(item)) return new BSON.Binary(bytes(item));
  seen.add(item);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(item);
    for (const key of Reflect.ownKeys(descriptors)) {
      const descriptor = Reflect.get(descriptors, key);
      if (!("value" in descriptor) || typeof descriptor.value === "function") invalid();
    }
    const data = (key: string): unknown => descriptors[key]?.value;
    const nested = (key: string) => snapshot(data(key), seen);
    const prototype = Object.getPrototypeOf(item);
    if (Array.isArray(item)) {
      if (item.length > LIMITS.resultBytes) throw new RunnelError("ResultTooLarge");
      return Array.from({ length: item.length }, (_, i) => nested(String(i)));
    }
    switch (prototype) {
      case Object.prototype:
      case null:
        return Object.fromEntries(Object.keys(item).map((key) => [key, nested(key)]));
      case Date.prototype: {
        const time = Date.prototype.getTime.call(item);
        return Number.isFinite(time) ? new Date(time) : invalid();
      }
      case RegExp.prototype:
        if (Reflect.ownKeys(item).some((key) => key !== "lastIndex")) invalid();
        return new RegExp((item as RegExp).source, (item as RegExp).flags);
      case BSON.Long.prototype:
      case BSON.Timestamp.prototype: {
        const low = integer(data("low"), -2147483648, 2147483647);
        const high = integer(data("high"), -2147483648, 2147483647);
        const unsigned = data("unsigned");
        if (typeof unsigned !== "boolean") invalid();
        if (prototype === BSON.Timestamp.prototype)
          return new BSON.Timestamp({ t: high >>> 0, i: low >>> 0 });
        if (unsigned && high < 0) invalid();
        return BSON.Long.fromBits(low, high, unsigned);
      }
      case BSON.Int32.prototype:
        return new BSON.Int32(integer(data("value"), -2147483648, 2147483647));
      case BSON.Double.prototype: {
        const value = data("value");
        return typeof value === "number" ? new BSON.Double(value) : invalid();
      }
      case BSON.ObjectId.prototype: {
        const buffer = Buffer.alloc(12);
        for (let i = 0; i < 4; i++)
          buffer.writeUIntBE(integer(data(`i${i}`), 0, 0xffffff), 3 * i, 3);
        return new BSON.ObjectId(buffer);
      }
      case BSON.Decimal128.prototype:
        return new BSON.Decimal128(bytes(data("bytes")));
      case BSON.Binary.prototype:
      case BSON.UUID.prototype: {
        const buffer = bytes(data("buffer"));
        const type = integer(data("sub_type"), 0, 255);
        const size = integer(data("position"), 0, buffer.length);
        if ((type === 4 && size !== 16) || (prototype === BSON.UUID.prototype && type !== 4))
          invalid();
        return new BSON.Binary(buffer.subarray(0, size), type);
      }
      case BSON.Code.prototype: {
        const scope = data("scope") == null ? undefined : nested("scope");
        if (scope !== undefined && (!scope || Object.getPrototypeOf(scope) !== Object.prototype))
          invalid();
        return new BSON.Code(string(data("code")), scope as Document | undefined);
      }
      case BSON.DBRef.prototype: {
        const db = data("db");
        const fields = nested("fields");
        if (!fields || Object.getPrototypeOf(fields) !== Object.prototype) invalid();
        return new BSON.DBRef(
          string(data("collection")),
          nested("oid") as BSON.ObjectId,
          db === undefined ? undefined : string(db),
          fields as Document
        );
      }
      case BSON.BSONSymbol.prototype:
        return new BSON.BSONSymbol(string(data("value")));
      case BSON.BSONRegExp.prototype:
        return new BSON.BSONRegExp(string(data("pattern")), string(data("options")));
      case BSON.MinKey.prototype:
        return new BSON.MinKey();
      case BSON.MaxKey.prototype:
        return new BSON.MaxKey();
      default:
        invalid();
    }
  } finally {
    seen.delete(item);
  }
}

export function result(value: unknown, format: Format): Json {
  try {
    const stable = snapshot(value === undefined ? null : value, new Set());
    const { result } = encode({ result: stable }, format);
    if (result === undefined) invalid();
    if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.resultBytes)
      throw new RunnelError("ResultTooLarge");
    return result;
  } catch (error) {
    if (error instanceof RunnelError) throw error;
    invalid();
  }
}
