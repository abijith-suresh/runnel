import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, readCatalog } from "./catalog.js";
import {
  type ConnectionTargetRequest,
  databaseChoices,
  resolveConnection,
  resolveConnectionTarget,
  type TargetSelectionError,
} from "./core/target.js";
import { errorRegistry } from "./error-codes.js";

function catalogTargets(catalog: Catalog) {
  return new Map(
    Object.entries(catalog.environments).map(([env, value]) => [
      env,
      { connections: new Map(Object.entries(value.connections)) },
    ])
  );
}

export function resolveCatalogTarget(catalog: Catalog, request: ConnectionTargetRequest) {
  return resolveConnectionTarget(catalogTargets(catalog), request);
}

export function resolveCatalogConnection(
  catalog: Catalog,
  request: Omit<ConnectionTargetRequest, "db">
) {
  return resolveConnection(catalogTargets(catalog), request);
}

export function targetError(catalog: Catalog, selection: TargetSelectionError) {
  let choices: string;
  if (selection._tag === "EnvironmentRequired" || selection._tag === "EnvironmentNotFound") {
    const names = Object.keys(catalog.environments).sort();
    choices =
      names.length === 0 ? "No environments are registered." : `Environments: ${names.join(", ")}.`;
  } else if (selection._tag === "DatabaseRequired" || selection._tag === "DatabaseNotFound") {
    const connection = catalog.environments[selection.env]!.connections[selection.connection]!;
    const known =
      selection._tag === "DatabaseRequired"
        ? databaseChoices(connection)
        : connection.refreshedAt === null
          ? []
          : [...new Set(connection.knownDatabases)].sort();
    choices =
      known.length > 0
        ? `Known databases: ${known.map((database) => JSON.stringify(database)).join(", ")}.`
        : connection.refreshedAt === null
          ? "Database choices are unknown. Run runnel ls --refresh."
          : selection._tag === "DatabaseRequired"
            ? "No non-system databases are cached. Run runnel ls --refresh."
            : "No databases are cached. Run runnel ls --refresh.";
  } else {
    const names = Object.keys(catalog.environments[selection.env]?.connections ?? {}).sort();
    choices =
      names.length === 0 ? "No connections are registered." : `Connections: ${names.join(", ")}.`;
  }
  // Error messages cross an IPC schema with a 1024-character limit.
  const message = `${errorRegistry[selection._tag].message} ${choices}`;
  return {
    code: selection._tag,
    message:
      message.length <= 950 ? message : `${message.slice(0, 950)}… Run runnel ls for all choices.`,
  };
}

/** Validate selectors offline before opening files or starting the daemon. */
export async function checkTarget(directory: string, request: ConnectionTargetRequest) {
  const catalog = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
  if (Result.isFailure(catalog)) return { ok: false as const, error: catalog.failure };
  const selected = resolveCatalogTarget(catalog.success, request);
  if (Result.isFailure(selected))
    return { ok: false as const, error: targetError(catalog.success, selected.failure) };
  return undefined;
}
