import { BSON, type Document } from "mongodb";
import {
  type Documents,
  type Document as Encoded,
  type Format,
  LIMITS,
  RunnelError,
} from "../../protocol.ts";

function checkIntegers(value: unknown): void {
  if (!value || typeof value !== "object") return;
  if (value instanceof BSON.Timestamp) return;
  if (value instanceof BSON.Long) {
    if (!Number.isSafeInteger(value.toNumber())) throw new RunnelError("ResultInexact");
  } else if (value instanceof BSON.Code) checkIntegers(value.scope);
  else if (value instanceof BSON.DBRef) {
    checkIntegers(value.oid);
    checkIntegers(value.fields);
  } else if (value instanceof Map) {
    for (const item of value.values()) checkIntegers(item);
  } else if (
    Array.isArray(value) ||
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) {
    for (const item of Object.values(value)) checkIntegers(item);
  }
}

export function encode(document: Document, format: Format): Encoded {
  if (format === "json") checkIntegers(document);
  try {
    return BSON.EJSON.serialize(document, { relaxed: format === "json" });
  } catch {
    throw new RunnelError("ResultInvalid");
  }
}

export async function collect(
  cursor: AsyncIterable<Document>,
  format: Format,
  limit: number,
  used = 0
): Promise<Documents> {
  const documents: Encoded[] = [];
  let bytes = used + 2;
  for await (const item of cursor) {
    if (documents.length === limit) return { documents, truncated: "documents" };
    const document = encode(item, format);
    bytes += Buffer.byteLength(JSON.stringify(document)) + (documents.length ? 1 : 0);
    if (bytes > LIMITS.resultBytes) return { documents, truncated: "bytes" };
    documents.push(document);
  }
  return { documents, truncated: false };
}
