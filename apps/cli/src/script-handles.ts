import { BSON } from "mongodb";
import type { ConnectionTargetRequest } from "./core/target.js";
import { QueryError } from "./query-input.js";
import { bounded } from "./worker-protocol.js";

export interface ScriptHandle {
  kind: string;
  properties: Record<string, string>;
  methods: Record<string, ScriptMethod>;
  close?(): Promise<void>;
}

export interface ScriptMethod {
  // Synchronous driver APIs create another handle or configure the current one.
  // Async APIs can also return handles (for example createCollection).
  chain?: "new" | "self";
  invoke(args: unknown[]): unknown;
}

export type HandleDescription = {
  id: number;
  kind: string;
  properties: Record<string, string>;
  methods: Record<string, "new" | "self" | "async">;
};

export type ScriptCall =
  | { connect: ConnectionTargetRequest }
  | { handle: number; method: string; args: string };

export type ScriptValue =
  | { handle: HandleDescription; target?: { env: string; db: string } }
  | { data: string };
export type ScriptReply =
  | { ok: true; value: ScriptValue }
  | { ok: false; error: { code: string; message: string } };

export function encodeScriptData(value: unknown): string {
  const encoded = Buffer.from(BSON.serialize({ value })).toString("base64");
  try {
    bounded(encoded);
  } catch {
    throw new QueryError("ResultTooLarge");
  }
  return encoded;
}

export function decodeScriptData(encoded: string): unknown {
  const { value } = BSON.deserialize(Buffer.from(encoded, "base64"), { promoteLongs: false });
  return value;
}

// A server-side handle is explicitly registered by the provider. Driver data
// cannot turn into another capability by containing matching property names.
const handles = new WeakSet<object>();
export function scriptHandle(handle: ScriptHandle): ScriptHandle {
  handles.add(handle);
  return handle;
}
export function isScriptHandle(value: unknown): value is ScriptHandle {
  return typeof value === "object" && value !== null && handles.has(value);
}
