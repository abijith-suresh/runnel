import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, readCatalog } from "./catalog.js";
import {
  type ConnectionSelectionError,
  type ConnectionTargetRequest,
  resolveConnectionTarget,
} from "./core/target.js";

/** Shared selection for worker execution and redacted history/discovery. */
export function resolveCatalogTarget(catalog: Catalog, request: ConnectionTargetRequest) {
  return resolveConnectionTarget(
    new Map(
      Object.entries(catalog.environments).map(([env, value]) => [
        env,
        {
          connections: new Map(Object.entries(value.connections)),
        },
      ])
    ),
    request
  );
}

export const targetMessages = {
  EnvironmentRequired: "Specify an environment with -e or --env.",
  EnvironmentNotFound: "The named environment is not configured.",
  ConnectionRequired: "Specify a connection with -c or --connection.",
  ConnectionNotFound: "The named connection is not configured.",
  DatabaseRequired: "Specify a database with -d or --db.",
};

export function targetError(catalog: Catalog, selection: ConnectionSelectionError) {
  let choices: string;
  if (selection._tag === "EnvironmentRequired" || selection._tag === "EnvironmentNotFound") {
    const names = Object.keys(catalog.environments).sort();
    choices =
      names.length === 0 ? "No environments are registered." : `Environments: ${names.join(", ")}.`;
  } else {
    const connections = Object.entries(catalog.environments[selection.env]?.connections ?? {});
    const names = connections.map(([name]) => name).sort();
    const known = connections
      .filter(([name]) => selection._tag !== "DatabaseRequired" || selection.connection === name)
      .filter(
        ([, connection]) => connection.refreshedAt !== null && connection.knownDatabases.length > 0
      )
      .map(
        ([name, connection]) =>
          `${name}: ${connection.knownDatabases.map((database) => JSON.stringify(database)).join(", ")}`
      );
    choices =
      names.length === 0 ? "No connections are registered." : `Connections: ${names.join(", ")}.`;
    if (selection._tag === "DatabaseRequired") {
      const selected = catalog.environments[selection.env]?.connections[selection.connection];
      if (selected?.refreshedAt === null)
        choices += " Database choices are unknown. Run runnel ls --refresh.";
      else if (known.length === 0) choices += " No databases are cached.";
    }
    if (known.length > 0) choices += ` Known databases by connection: ${known.join("; ")}.`;
  }
  // Error messages cross an IPC schema with a 1024-character limit.
  const message = `${targetMessages[selection._tag]} ${choices}`;
  return {
    code: selection._tag,
    message:
      message.length <= 950 ? message : `${message.slice(0, 950)}… Run runnel ls for all choices.`,
  };
}

/** Validate omitted selectors offline before opening files or starting the daemon. */
export async function checkTarget(directory: string, request: ConnectionTargetRequest) {
  if (request.env !== undefined && request.connection !== undefined && request.db !== undefined)
    return undefined;
  const catalog = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
  if (Result.isFailure(catalog)) return { ok: false as const, error: catalog.failure };
  const selected = resolveCatalogTarget(catalog.success, request);
  if (Result.isFailure(selected))
    return { ok: false as const, error: targetError(catalog.success, selected.failure) };
  return undefined;
}
