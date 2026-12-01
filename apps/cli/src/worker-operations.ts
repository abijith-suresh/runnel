import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, catalogSetupMessage, isDatabaseName, readCatalog } from "./catalog.js";
import { createMongoPool, type MongoPool } from "./providers/mongodb/pool.js";
import { createMongoProvider, mongoFailure } from "./providers/mongodb/provider.js";
import type { Provider } from "./providers/provider.js";
import { QueryError } from "./query-input.js";
import { credentialStore } from "./secrets.js";
import { resolveCatalogTarget, targetError, targetMessages } from "./targets.js";
import {
  bounded,
  decodeOperation,
  failure,
  type WorkerOperation,
  type WorkerResult,
} from "./worker-protocol.js";

// Keep catalog-derived diagnostics separate from exceptions a script can mutate.
const targetFailures = new WeakMap<QueryError, ReturnType<typeof targetError>>();

const operationMessages = {
  ...targetMessages,
  CatalogSetupRequired: catalogSetupMessage,
  ProviderUnsupported: "This Runnel installation does not support the configured provider.",
  ProviderOperationUnsupported: "This operation requires a connection of a compatible provider.",
  CatalogInvalid: "The catalog mapping or schema is invalid. Check names and secret references.",
  CatalogUnavailable: "Cannot read the Runnel catalog. Check its path, permissions, and format.",
  SecretNotFound:
    "The configured credential is missing. Run runnel ls, then have a human run runnel connection rotate NAME -e ENV in a terminal.",
  TargetChanged:
    "The connection mappings changed while resolving credentials. Start a new operation to use the current catalog.",
  SecretUnavailable: "OS credential storage is unavailable or locked. Unlock it and retry.",
  SecretReferenceInvalid: "The credential reference is invalid.",
  SecretInvalid: "The connection secret is empty or exceeds the size limit.",
  InputInvalid: "The operation input is invalid. Check JSON values, names, and option shapes.",
  InputTooLarge: "The operation input exceeds its allowed size.",
  CollectionNotFound: "The named collection does not exist.",
  ResultPrecisionLoss: "Use --format ejson to preserve this BSON Int64 value.",
  ResultEncodingFailed:
    "Return JSON/BSON data without nested undefined, native handles, cursors, accessors, functions, cycles, or unsupported classes. Await cursor.toArray() for bounded cursor results. Use null for missing values or omit undefined object properties.",
  ResultTooLarge: "The operation result exceeds its allowed size. Return a bounded result.",
  ScriptUnavailable:
    "Cannot read the JavaScript entry script. Use a regular .mjs or .js file up to 1 MiB; CLI paths resolve from the current directory.",
  ScriptInvalid:
    "Cannot load the JavaScript module and its imports. Default-export a function and reset after fixing it.",
  ScriptChanged: "The loaded entry script changed. Reset the worker before running it again.",
  ScriptTimedOut: "The script exceeded its deadline. It was not retried.",
  ScriptStopped: "The script runner was stopped. The script was not retried.",
  ScriptScopeEnded: "The script operation has already ended.",
} as const;

/** Never include driver messages, URIs, documents or stacks in application errors. */
export function databaseFailure(error: unknown, mapError = mongoFailure): WorkerResult {
  try {
    if (error instanceof QueryError) {
      // Scripts can catch and mutate application errors; never copy their messages.
      const target = targetFailures.get(error);
      if (target) return failure(target.code, target.message);
      const code = error.code;
      if (typeof code === "string" && Object.hasOwn(operationMessages, code))
        return failure(code, operationMessages[code as keyof typeof operationMessages]);
      return failure("DatabaseOperationFailed", "The operation could not be completed.");
    }
  } catch {
    return failure("DatabaseOperationFailed", "The operation could not be completed.");
  }
  return mapError(error);
}

const boundedResult = (result: WorkerResult): WorkerResult => {
  try {
    bounded(result);
    return result;
  } catch {
    return failure("ResultTooLarge", "The operation result exceeds the IPC size limit.");
  }
};

export function workerOperations(
  directory: string,
  pool: MongoPool = createMongoPool(),
  secrets = credentialStore(),
  inspectionPool: () => MongoPool = createMongoPool,
  additionalProviders: readonly Provider[] = []
) {
  const mongodb = createMongoProvider(pool);
  const providers = new Map(
    [mongodb, ...additionalProviders].map((provider) => [provider.name, provider])
  );
  const temporaryProviders = new Set<Provider>();
  const providerFor = (name: string) => {
    const provider = providers.get(name);
    if (!provider)
      throw new QueryError("ProviderUnsupported", operationMessages.ProviderUnsupported);
    return provider;
  };
  let closing: Promise<void> | undefined;
  const catalogSnapshot = async (): Promise<Catalog> => {
    const result = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
    if (Result.isFailure(result)) throw new QueryError(result.failure.code, result.failure.message);
    return result.success;
  };
  const operationDatabase = (signal?: AbortSignal) => {
    let snapshot: Promise<Catalog> | undefined;
    // The shared promise owns the actual reference and its bounded retry, so a
    // parallel caller cannot mistake another read's failure for its own reference.
    const credentials = new Map<string, Promise<string>>();
    const credential = async (
      catalog: Catalog,
      env: string,
      connection: string,
      initialReference: string,
      target: Parameters<typeof resolveCatalogTarget>[1],
      db: string
    ): Promise<string> => {
      let reference = initialReference;
      for (let refreshes = 0; ; refreshes++) {
        const secret = await Effect.runPromise(
          secrets.read(reference).pipe(Effect.result),
          signal ? { signal } : {}
        );
        if (Result.isSuccess(secret)) return secret.success;
        if (secret.failure.code !== "SecretNotFound" || refreshes === 2)
          throw new QueryError(secret.failure.code, secret.failure.message);
        // Only retry credential resolution before acquiring any handle for this
        // connection. Keep the snapshot's mappings, or fail instead of mixing them
        // with a replacement registration's credential. Never replay database work.
        const current = await catalogSnapshot();
        const replacement = current.environments[env]?.connections[connection];
        const selection = resolveCatalogTarget(current, target);
        if (
          !replacement ||
          replacement.provider !== catalog.environments[env]?.connections[connection]?.provider ||
          Result.isFailure(selection) ||
          selection.success.env !== env ||
          selection.success.connection !== connection ||
          selection.success.db !== db
        )
          throw new QueryError("TargetChanged", operationMessages.TargetChanged);
        if (replacement.secretRef === reference)
          throw new QueryError(secret.failure.code, secret.failure.message);
        reference = replacement.secretRef;
      }
    };
    return async (target: { env?: string; db?: string; connection?: string }) => {
      // Every target in an operation uses the same catalog snapshot.
      snapshot ??= catalogSnapshot();
      const catalog = await snapshot;
      signal?.throwIfAborted();
      const selected = resolveCatalogTarget(catalog, target);
      if (Result.isFailure(selected)) {
        const description = targetError(catalog, selected.failure);
        const error = new QueryError(description.code, description.message);
        targetFailures.set(error, description);
        throw error;
      }
      const { env, db, connection: connectionName } = selected.success;
      if (!isDatabaseName(db)) throw new QueryError("InputInvalid", operationMessages.InputInvalid);
      const environment = catalog.environments[env];
      const connection = environment?.connections[connectionName];
      if (!connection) throw new QueryError("CatalogInvalid", "The catalog mapping is invalid.");
      const key = JSON.stringify([env, connectionName]);
      return {
        env,
        db,
        key,
        provider: providerFor(connection.provider),
        credential: () => {
          let pending = credentials.get(key);
          if (!pending) {
            pending = credential(catalog, env, connectionName, connection.secretRef, target, db);
            credentials.set(key, pending);
          }
          return pending;
        },
      };
    };
  };
  return {
    async execute(input: WorkerOperation, signal?: AbortSignal): Promise<WorkerResult> {
      if (closing)
        return failure(
          "WorkerStopped",
          "The database worker is closing. Requests were not retried."
        );
      // worker.ts serializes operations. Keep mappings and credentials local to
      // one operation so a later connect cannot retire an already acquired handle.
      const database = operationDatabase(signal);
      let provider = mongodb;
      try {
        let request: WorkerOperation;
        try {
          request = decodeOperation(input);
        } catch {
          return failure(
            "RequestInvalid",
            "The operation request is invalid or exceeds the IPC size limit."
          );
        }
        if (request.operation === "inspect") {
          const temporary = createMongoProvider(inspectionPool());
          temporaryProviders.add(temporary);
          try {
            const target = { key: "setup", credential: async () => request.uri };
            if (request.testOnly) {
              await temporary.test(target, signal);
              return { ok: true, data: { databases: [], truncated: false } };
            }
            return boundedResult({ ok: true, data: await temporary.listDatabases(target, signal) });
          } finally {
            await temporary.close();
            temporaryProviders.delete(temporary);
          }
        }
        if (request.operation === "inspectConnection") {
          const target = await database({ ...request, db: "admin" });
          provider = target.provider;
          if (request.testOnly) await provider.test(target, signal);
          return boundedResult({ ok: true, data: await provider.listDatabases(target, signal) });
        }
        if (
          request.operation !== "run" &&
          request.operation !== "list" &&
          request.operation !== "describe"
        ) {
          const resolution = database(request);
          const target = await resolution.catch(() => undefined);
          // For an unresolved target, keep MongoDB input validation ahead of the target error.
          provider = target?.provider ?? mongodb;
          if (
            provider !== mongodb &&
            (request.operation === "find" || request.operation === "aggregate")
          )
            throw new QueryError(
              "ProviderOperationUnsupported",
              operationMessages.ProviderOperationUnsupported
            );
          return boundedResult(await provider.query(request, () => resolution, signal));
        }
        const target = await database(request);
        provider = target.provider;
        if (request.operation === "run") {
          return boundedResult(
            await provider.runScript(target, request, async (selection) => {
              const next = await database(selection);
              if (next.provider !== provider)
                throw new QueryError(
                  "ProviderOperationUnsupported",
                  operationMessages.ProviderOperationUnsupported
                );
              return next;
            })
          );
        }
        if (request.operation === "list")
          return boundedResult(await provider.listCollections(target, signal));
        return boundedResult(await provider.describe(target, request, signal));
      } catch (error) {
        const result = databaseFailure(error, provider.mapError);
        return input.operation === "run" &&
          !result.ok &&
          result.error.code === "DatabaseOperationFailed"
          ? failure(
              "ScriptFailed",
              "The script failed. Its error details were omitted; it was not retried."
            )
          : result;
      }
    },
    close: () => {
      if (closing) return closing;
      closing = Promise.allSettled(
        [...providers.values(), ...temporaryProviders].map((owned) =>
          Promise.resolve().then(() => owned.close())
        )
      ).then((outcomes) => {
        if (outcomes.some((outcome) => outcome.status === "rejected"))
          throw new Error("Cannot close all worker pools.");
      });
      return closing;
    },
  };
}
