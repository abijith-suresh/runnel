import * as Result from "effect/Result";

export interface ConnectionTargetRequest {
  readonly env?: string;
  readonly db?: string;
  readonly connection?: string;
}

export interface EnvironmentTargets {
  readonly connections: ReadonlyMap<
    string,
    {
      readonly knownDatabases: readonly string[];
      readonly refreshedAt: string | null;
    }
  >;
}

export interface ConnectionTarget {
  readonly env: string;
  readonly connection: string;
  readonly db: string;
}

const systemDatabases = new Set(["admin", "local", "config"]);

export type ConnectionSelectionError =
  | { readonly _tag: "EnvironmentRequired" }
  | { readonly _tag: "EnvironmentNotFound"; readonly env: string }
  | { readonly _tag: "ConnectionRequired"; readonly env: string }
  | { readonly _tag: "ConnectionNotFound"; readonly env: string };

export type TargetSelectionError =
  | ConnectionSelectionError
  | {
      readonly _tag: "DatabaseRequired" | "DatabaseNotFound";
      readonly env: string;
      readonly connection: string;
    };

export function databaseChoices(entry: {
  readonly knownDatabases: readonly string[];
  readonly refreshedAt: string | null;
}) {
  if (entry.refreshedAt === null) return [];
  return [...new Set(entry.knownDatabases)].filter((db) => !systemDatabases.has(db)).sort();
}

export function resolveConnection(
  available: ReadonlyMap<string, EnvironmentTargets>,
  requested: Omit<ConnectionTargetRequest, "db">
) {
  const env = requested.env ?? (available.size === 1 ? available.keys().next().value : undefined);
  if (env === undefined)
    return Result.fail<ConnectionSelectionError>({ _tag: "EnvironmentRequired" });
  const selected = available.get(env);
  if (selected === undefined)
    return Result.fail<ConnectionSelectionError>({ _tag: "EnvironmentNotFound", env });
  const connection =
    requested.connection ??
    (selected.connections.size === 1 ? selected.connections.keys().next().value : undefined);
  if (connection === undefined)
    return Result.fail<ConnectionSelectionError>({ _tag: "ConnectionRequired", env });
  const entry = selected.connections.get(connection);
  if (entry === undefined)
    return Result.fail<ConnectionSelectionError>({ _tag: "ConnectionNotFound", env });
  return Result.succeed({ env, connection, entry });
}

export function resolveConnectionTarget(
  available: ReadonlyMap<string, EnvironmentTargets>,
  requested: ConnectionTargetRequest
): Result.Result<ConnectionTarget, TargetSelectionError> {
  const selected = resolveConnection(available, requested);
  if (Result.isFailure(selected)) return Result.fail(selected.failure);
  const { env, connection, entry } = selected.success;
  if (requested.db !== undefined) {
    if (entry.refreshedAt === null || !entry.knownDatabases.includes(requested.db))
      return Result.fail({ _tag: "DatabaseNotFound", env, connection });
    return Result.succeed({ env, connection, db: requested.db });
  }
  const known = databaseChoices(entry);
  const db = known.length === 1 ? known[0] : undefined;
  if (db === undefined) return Result.fail({ _tag: "DatabaseRequired", env, connection });
  return Result.succeed({ env, connection, db });
}
