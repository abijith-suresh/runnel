import { BSON } from "mongodb";
import { executeQuery, prepareQuery } from "../../mongodb-query.js";
import { createScriptRunner, prepareScript } from "../../script-runner.js";
import { failure, nameLimit, type WorkerResult } from "../../worker-protocol.js";
import type { Provider, ProviderConnection, ProviderDatabase } from "../provider.js";
import { mongoRegistration } from "./connection.js";
import type { MongoPool } from "./pool.js";

export function mongoFailure(error: unknown): WorkerResult {
  try {
    const rawCode =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    // promoteValues:false preserves query BSON values, including numeric server error fields.
    const code =
      rawCode instanceof BSON.Int32 || rawCode instanceof BSON.Double
        ? rawCode.value
        : rawCode instanceof BSON.Long
          ? rawCode.toNumber()
          : rawCode;
    if (code === 26) return failure("CollectionNotFound", "The named collection does not exist.");
    if (code === 50) return failure("DatabaseTimedOut", "MongoDB exceeded its operation deadline.");
    if ([2, 9, 14, 72].includes(code as number))
      return failure(
        "QueryInvalid",
        "MongoDB rejected the query or pipeline. Check its operators and values."
      );
    if (code === 13)
      return failure(
        "PermissionDenied",
        "The database user does not have permission for this operation."
      );
    if (code === 18)
      return failure(
        "AuthenticationFailed",
        "MongoDB rejected the configured credentials. Have a human use runnel connection rotate NAME -e ENV in a terminal to replace them."
      );
    const name = error instanceof Error ? error.name : "";
    if (name === "MongoOperationTimeoutError")
      return failure("DatabaseTimedOut", "MongoDB exceeded its operation deadline.");
    if (name === "MongoInvalidArgumentError")
      return failure("QueryInvalid", "The query arguments are invalid.");
    if (name === "MongoParseError")
      return failure(
        "ConnectionInvalid",
        "The MongoDB connection string is invalid. Check it and retry registration."
      );
    if (/Network|ServerSelection/.test(name))
      return failure(
        "DatabaseUnavailable",
        "Cannot reach MongoDB. Check the connection and retry."
      );
  } catch {
    // Arbitrary awaited JavaScript errors may have throwing accessors or coercions.
  }
  return failure("DatabaseOperationFailed", "MongoDB could not complete the operation.");
}

export function createMongoProvider(pool: MongoPool): Provider {
  const scripts = createScriptRunner();
  const admin = async (target: ProviderConnection) =>
    pool.database(target.key, await target.credential(), "admin");
  const database = async (target: ProviderDatabase) =>
    pool.database(target.key, await target.credential(), target.db);
  return {
    ...mongoRegistration,
    async test(target, signal) {
      await (await admin(target)).command(
        { ping: 1 },
        { timeoutMS: 10000, ...(signal ? { signal } : {}) }
      );
    },
    async listDatabases(target, signal) {
      const result = await (await admin(target)).admin().listDatabases({
        nameOnly: true,
        authorizedDatabases: true,
        ...(signal ? { signal } : {}),
        timeoutMS: 10000,
      });
      const names = result.databases.map(({ name }) => name).sort();
      return { databases: names.slice(0, nameLimit), truncated: names.length > nameLimit };
    },
    async listCollections(target) {
      const cursor = (await database(target)).listCollections(
        {},
        { nameOnly: true, authorizedCollections: true, timeoutMS: 10000 }
      );
      try {
        const collections: Array<{ name: string; type: string }> = [];
        for await (const item of cursor) {
          collections.push({ name: item.name, type: item.type ?? "unknown" });
          if (collections.length > nameLimit) break;
        }
        return {
          ok: true,
          data: {
            env: target.env,
            db: target.db,
            collections: collections.slice(0, nameLimit),
            truncated: collections.length > nameLimit,
          },
        };
      } finally {
        await cursor.close();
      }
    },
    async describe(target, request) {
      return executeQuery(await database(target), request, target.env, target.db, {});
    },
    async query(request, resolve) {
      const prepared = prepareQuery(request);
      const target = await resolve();
      return executeQuery(await database(target), request, target.env, target.db, prepared);
    },
    async runScript(target, request, connect) {
      const args = prepareScript(request);
      return scripts.execute(
        request,
        async () => ({ env: target.env, db: target.db, handle: await database(target) }),
        async (selection) => database(await connect(selection)),
        args
      );
    },
    mapError: mongoFailure,
    close() {
      scripts.close();
      return pool.close();
    },
  };
}
