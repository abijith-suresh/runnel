import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, readCatalog } from "./catalog.js";
import type { ManagementError } from "./management.js";

export function describeEnvironments(catalog: Catalog) {
  return Object.keys(catalog.environments)
    .sort()
    .map((name) => {
      const { defaultConnection, connections } = catalog.environments[name]!;
      return {
        name,
        ...(defaultConnection === undefined ? {} : { defaultConnection }),
        connections: Object.keys(connections)
          .sort()
          .map((name) => {
            const { provider, defaultDatabase, knownDatabases } = connections[name]!;
            return {
              name,
              provider,
              ...(defaultDatabase === undefined ? {} : { defaultDatabase }),
              knownDatabases,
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
  if (refresh) {
    const { inspectConnection } = await import("./management.js");
    let failure: ManagementError | undefined;
    for (const env of describeEnvironments(catalog.success)) {
      for (const connection of env.connections) {
        const result = await inspectConnection(
          directory,
          { env: env.name, connection: connection.name },
          true
        );
        if (result.ok) truncated ||= result.data.truncated;
        else failure ??= result.error;
      }
    }
    if (failure) return { ok: false as const, error: failure };
    catalog = await read();
    if (Result.isFailure(catalog)) return { ok: false as const, error: catalog.failure };
  }
  return {
    ok: true as const,
    data: {
      environments: describeEnvironments(catalog.success),
      ...(truncated ? { truncated } : {}),
    },
  };
}
