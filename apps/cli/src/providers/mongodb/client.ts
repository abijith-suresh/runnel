import { BSON, MongoClient } from "mongodb";
import { type ErrorCode, RunnelError } from "../../protocol.ts";

export function openClient(uri: string, monitorCommands = false) {
  try {
    return new MongoClient(uri, {
      appName: "runnel",
      maxPoolSize: 10,
      minPoolSize: 0,
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      monitorCommands,
    });
  } catch {
    throw new RunnelError("ConnectionInvalid");
  }
}

// promoteValues:false also preserves the numeric type of a server error code.
export function number(value: unknown) {
  if (value instanceof BSON.Long) return value.toNumber();
  if (value instanceof BSON.Int32 || value instanceof BSON.Double) return value.value;
  return typeof value === "number" ? value : NaN;
}

export function failure(error: unknown, fallback: ErrorCode = "DatabaseFailed"): RunnelError {
  if (error instanceof RunnelError) return error;
  const code = error && typeof error === "object" && "code" in error ? number(error.code) : NaN;
  if (code === 13) return new RunnelError("PermissionDenied");
  if (code === 18) return new RunnelError("AuthenticationFailed");
  if (code === 26) return new RunnelError("CollectionNotFound");
  if (code === 50) return new RunnelError("DatabaseTimedOut");
  if ([2, 9, 14, 72].includes(code)) return new RunnelError("QueryInvalid");
  if (error instanceof Error) {
    if (error.name === "MongoOperationTimeoutError") return new RunnelError("DatabaseTimedOut");
    if (error.name === "MongoInvalidArgumentError") return new RunnelError("QueryInvalid");
    if (error.name === "MongoParseError") return new RunnelError("ConnectionInvalid");
    if (/Network|ServerSelection/.test(error.name)) return new RunnelError("DatabaseUnavailable");
  }
  return new RunnelError(fallback);
}
