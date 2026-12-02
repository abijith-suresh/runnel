import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, isDatabaseName, readCatalog } from "./catalog.js";
import { isErrorCode } from "./error-codes.js";
import { createMongoPool, type MongoPool } from "./providers/mongodb/pool.js";
import { createMongoProvider, mongoFailure } from "./providers/mongodb/provider.js";
import type { Provider } from "./providers/provider.js";
import { QueryError } from "./query-input.js";
import { createScriptBroker } from "./script-broker.js";
import { credentialStore } from "./secrets.js";
import { resolveCatalogConnection, resolveCatalogTarget, targetError } from "./targets.js";
import {
  bounded,
  decodeOperation,
  failure,
  type WorkerOperation,
  type WorkerResult,
} from "./worker-protocol.js";

// Keep catalog-derived diagnostics separate from exceptions a script can mutate.
const targetFailures = new WeakMap<QueryError, ReturnType<typeof targetError>>();

/** Never include driver messages, URIs, documents or stacks in application errors. */
export function databaseFailure(error: unknown, mapError = mongoFailure): WorkerResult {
  try {
    if (error instanceof QueryError) {
      // Scripts can catch and mutate application errors; never copy their messages.
      const target = targetFailures.get(error);
      if (target) return failure(target.code, target.message);
      const code = error.code;
      if (typeof code === "string" && isErrorCode(code)) return failure(code);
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
  additionalProviders: readonly (() => Provider)[] = []
) {
  const mongodb = createMongoProvider(pool);
  const providers = new Map<string, Provider>([[mongodb.name, mongodb]]);
  const inspectionProviders = new Map<string, () => Provider>([
    [mongodb.name, () => createMongoProvider(inspectionPool())],
  ]);
  for (const open of additionalProviders) {
    const provider = open();
    providers.set(provider.name, provider);
    inspectionProviders.set(provider.name, open);
  }
  const temporaryProviders = new Set<Provider>();
  const providerFor = (name: string) => {
    const provider = providers.get(name);
    if (!provider) throw new QueryError("ProviderUnsupported");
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
      target: Parameters<typeof resolveCatalogConnection>[1]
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
        const selection = resolveCatalogConnection(current, target);
        if (
          !replacement ||
          replacement.provider !== catalog.environments[env]?.connections[connection]?.provider ||
          selection._tag === "Failure" ||
          selection.success.env !== env ||
          selection.success.connection !== connection
        )
          throw new QueryError("TargetChanged");
        if (replacement.secretRef === reference)
          throw new QueryError(secret.failure.code, secret.failure.message);
        reference = replacement.secretRef;
      }
    };
    const resolve = async (
      target: Parameters<typeof resolveCatalogTarget>[1],
      connectionOnly = false
    ) => {
      // Every target in an operation uses the same catalog snapshot.
      snapshot ??= catalogSnapshot();
      const catalog = await snapshot;
      signal?.throwIfAborted();
      const selected = connectionOnly
        ? resolveCatalogConnection(catalog, target)
        : resolveCatalogTarget(catalog, target);
      if (selected._tag === "Failure") {
        const description = targetError(catalog, selected.failure);
        const error = new QueryError(description.code, description.message);
        targetFailures.set(error, description);
        throw error;
      }
      const { env, connection: connectionName } = selected.success;
      const db = "db" in selected.success ? selected.success.db : undefined;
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
            pending = credential(catalog, env, connectionName, connection.secretRef, target);
            credentials.set(key, pending);
          }
          return pending;
        },
      };
    };
    return {
      connection: (target: Parameters<typeof resolveCatalogConnection>[1]) => resolve(target, true),
      database: async (target: Parameters<typeof resolveCatalogTarget>[1]) => {
        if (target.db !== undefined && !isDatabaseName(target.db))
          throw new QueryError("InputInvalid");
        const resolved = await resolve(target);
        if (resolved.db === undefined) throw new QueryError("CatalogInvalid");
        return { ...resolved, db: resolved.db };
      },
    };
  };
  return {
    scriptBroker(signal: AbortSignal) {
      // Resolve the primary and all subsequent targets from the same snapshot.
      // Credentials are loaded and used exclusively in this process.
      let database: ReturnType<typeof operationDatabase>["database"] | undefined;
      return createScriptBroker(
        async (selection, signal) => {
          database ??= operationDatabase(signal).database;
          const target = await database(selection);
          const mapError = (error: unknown) => databaseFailure(error, target.provider.mapError);
          try {
            return {
              handle: await target.provider.scriptDatabase(target, signal),
              env: target.env,
              db: target.db,
              mapError,
            };
          } catch (error) {
            const mapped = mapError(error);
            if (!mapped.ok) throw new QueryError(mapped.error.code);
            throw error;
          }
        },
        databaseFailure,
        signal
      );
    },
    async execute(input: WorkerOperation, signal?: AbortSignal): Promise<WorkerResult> {
      if (closing)
        return failure(
          "WorkerStopped",
          "The database worker is closing. Requests were not retried."
        );
      // worker.ts serializes operations. Keep mappings and credentials local to
      // one operation so a later connect cannot retire an already acquired handle.
      const { database, connection } = operationDatabase(signal);
      let provider: Provider = mongodb;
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
          const open = inspectionProviders.get(request.provider ?? "mongodb");
          if (!open) return failure("ProviderUnsupported");
          const temporary = open();
          provider = temporary;
          temporaryProviders.add(temporary);
          try {
            if (request.provider !== undefined) {
              try {
                temporary.validateConnection(request.uri);
              } catch {
                return failure("ConnectionInvalid");
              }
            }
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
          const target = await connection(request);
          provider = target.provider;
          if (request.testOnly) await provider.test(target, signal);
          return boundedResult({ ok: true, data: await provider.listDatabases(target, signal) });
        }
        if (request.operation === "find" || request.operation === "aggregate") {
          return boundedResult(
            await mongodb.nativeQuery(
              request,
              async () => {
                const target = await database(request);
                if (target.provider !== mongodb)
                  throw new QueryError("ProviderOperationUnsupported");
                return target;
              },
              signal
            )
          );
        }
        if (request.operation === "run") return failure("ProviderOperationUnsupported");
        const target = await database(request);
        provider = target.provider;
        if (request.operation === "list")
          return boundedResult(await provider.listCollections(target, signal));
        if (request.operation === "describe")
          return boundedResult(await provider.describe(target, request, signal));
        return boundedResult(await provider.query(request, target, signal));
      } catch (error) {
        return databaseFailure(error, provider.mapError);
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
