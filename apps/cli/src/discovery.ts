import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, readCatalog } from "./catalog.js";

export function describeEnvironments(
  catalog: Catalog,
  refreshErrors?: ReadonlyMap<string, ReadonlyMap<string, string>>
) {
  return Object.keys(catalog.environments)
    .sort()
    .map((name) => {
      const { defaultConnection, connections } = catalog.environments[name]!;
      const errors = refreshErrors?.get(name);
      return {
        name,
        ...(defaultConnection === undefined ? {} : { defaultConnection }),
        connections: Object.keys(connections)
          .sort()
          .map((name) => {
            const { provider, defaultDatabase, knownDatabases, refreshedAt } = connections[name]!;
            const code = errors?.get(name);
            return {
              name,
              provider,
              ...(defaultDatabase === undefined ? {} : { defaultDatabase }),
              knownDatabases,
              refreshedAt,
              ...(code === undefined ? {} : { refreshError: { code } }),
            };
          }),
      };
    });
}

export async function listCatalog(directory: string, refresh = false) {
  const read = () => Effect.runPromise(readCatalog(directory).pipe(Effect.result));
  let catalog = await read();
  if (Result.isFailure(catalog)) return { ok: false as const, error: catalog.failure };
  let truncated = false;
  const refreshErrors = new Map<string, Map<string, string>>();
  if (refresh) {
    const { inspectConnection } = await import("./management.js");
    const { registeredErrorCode } = await import("./history.js");
    for (const env of describeEnvironments(catalog.success)) {
      const errors = new Map<string, string>();
      for (const connection of env.connections) {
        const result = await inspectConnection(
          directory,
          { env: env.name, connection: connection.name },
          true
        );
        if (result.ok) truncated ||= result.data.truncated;
        else errors.set(connection.name, registeredErrorCode(result.error.code));
      }
      if (errors.size > 0) refreshErrors.set(env.name, errors);
    }
    catalog = await read();
    if (Result.isFailure(catalog)) return { ok: false as const, error: catalog.failure };
  }
  return {
    ok: refreshErrors.size === 0,
    data: {
      environments: describeEnvironments(catalog.success, refreshErrors),
      ...(truncated ? { truncated } : {}),
    },
  };
}
