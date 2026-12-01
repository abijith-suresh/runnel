import type { Catalog } from "./catalog.js";
import { type ConnectionTargetRequest, resolveConnectionTarget } from "./core/target.js";

/** Shared selection for worker execution and redacted history/discovery. */
export function resolveCatalogTarget(catalog: Catalog, request: ConnectionTargetRequest) {
  return resolveConnectionTarget(
    new Map(
      Object.entries(catalog.environments).map(([env, value]) => [
        env,
        {
          ...value,
          connections: new Map(Object.entries(value.connections)),
        },
      ])
    ),
    request
  );
}
