import * as Schema from "effect/Schema";
import type { DaemonResponse } from "./daemon-protocol.js";
import { type ErrorCode, errorRegistry, isErrorCode } from "./error-codes.js";
import type { WorkerOperation } from "./worker-protocol.js";

const name = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const db = Schema.String.check(Schema.isPattern(/^[^\0]{1,63}$/));
const collection = Schema.String.check(Schema.isPattern(/^[^\0]{1,1024}$/));
const query = Schema.String.check(Schema.isMaxLength(16384));
const integer = (minimum: number, maximum: number) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum, maximum }));
const target = { env: name, connection: name };
const request = Schema.Union([
  Schema.Struct({ action: Schema.Literal("databases"), ...target }),
  Schema.Struct({ action: Schema.Literal("collections"), ...target, db }),
  Schema.Struct({
    action: Schema.Literal("find"),
    ...target,
    db,
    collection,
    filter: query,
    sort: Schema.optionalKey(query),
    limit: integer(1, 1000),
    skip: integer(0, 2147483647),
  }),
  Schema.Struct({ action: Schema.Literal("count"), ...target, db, collection, filter: query }),
]);
export type BrowseRequest = typeof request.Type;
export const decodeBrowseRequest = Schema.decodeUnknownSync(request, {
  onExcessProperty: "error",
});

/**
 * The only provider operations the browser can reach. Each one reads; none takes a pipeline,
 * a script or an output path.
 */
export const browseOperations = ["inspectConnection", "list", "find", "count"] as const;

/** Maps a browser request to the same provider operation the CLI sends. Listing databases also
 * records them in the catalog, as a connection test does. */
export function browseOperation(input: BrowseRequest): WorkerOperation {
  const { env, connection } = input;
  switch (input.action) {
    case "databases":
      return { operation: "inspectConnection", env, connection };
    case "collections":
      return { operation: "list", env, connection, db: input.db };
    case "find":
      return {
        operation: "find",
        env,
        connection,
        db: input.db,
        collection: input.collection,
        format: "ejson",
        filter: input.filter || "{}",
        ...(input.sort ? { sort: input.sort } : {}),
        limit: input.limit,
        skip: input.skip,
      };
    case "count":
      return {
        operation: "count",
        env,
        connection,
        db: input.db,
        collection: input.collection,
        format: "ejson",
        filter: input.filter || "{}",
      };
  }
}

// Worker messages are written for agents in a terminal; the browser gets its own wording.
const messages: Partial<Record<ErrorCode, string>> = {
  InputInvalid: "Enter a JSON or EJSON object.",
  InputTooLarge: "The filter or sort is too large.",
  QueryInvalid: "The database rejected the filter or sort.",
  AuthenticationFailed: "The database rejected the credentials. Replace the credential.",
  SecretNotFound: "The stored credential is missing. Replace the credential.",
  DatabaseNotFound: "The database is not known for this connection.",
  ConnectionNotFound: "The connection is not configured. Refresh the catalog.",
  EnvironmentNotFound: "The environment is not configured. Refresh the catalog.",
  ResultTooLarge: "The result is too large. Lower the limit.",
  ResultEncodingFailed: "Cannot show this result as EJSON.",
};
export function browseError(code: string) {
  if (!isErrorCode(code))
    return { code: "OperationFailed", message: errorRegistry.OperationFailed.message };
  return { code, message: messages[code] ?? errorRegistry[code].message };
}

/** The browser view of a provider result: no catalog internals, no connection details. */
export function browseResult(input: BrowseRequest, result: DaemonResponse) {
  if (!result.ok) return { ok: false as const, error: browseError(result.error.code) };
  const data = result.data;
  switch (input.action) {
    case "databases":
      if ("databases" in data)
        return {
          ok: true as const,
          data: { databases: data.databases, truncated: data.truncated },
        };
      break;
    case "collections":
      if ("collections" in data)
        return {
          ok: true as const,
          data: { collections: data.collections, truncated: data.truncated },
        };
      break;
    case "find":
      if ("documents" in data)
        return {
          ok: true as const,
          data: {
            documents: data.documents,
            truncated: data.truncated,
            ...(data.truncationReason ? { truncationReason: data.truncationReason } : {}),
            limits: data.limits,
          },
        };
      break;
    case "count":
      if ("count" in data)
        return {
          ok: true as const,
          data: {
            count: typeof data.count === "number" ? String(data.count) : data.count.$numberLong,
          },
        };
      break;
  }
  return { ok: false as const, error: browseError("OperationFailed") };
}
