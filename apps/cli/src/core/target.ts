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
  | { readonly _tag: "ConnectionNotFound"; readonly env: string }
  | { readonly _tag: "DatabaseRequired"; readonly env: string; readonly connection: string };

/** Resolve a pinned catalog by name. The database cache never restricts targeting. */
export function resolveConnectionTarget(
  available: ReadonlyMap<string, EnvironmentTargets>,
  requested: ConnectionTargetRequest
): Result.Result<ConnectionTarget, ConnectionSelectionError> {
  const env = requested.env ?? (available.size === 1 ? available.keys().next().value : undefined);
  if (env === undefined) return Result.fail({ _tag: "EnvironmentRequired" });
  const selected = available.get(env);
  if (selected === undefined) return Result.fail({ _tag: "EnvironmentNotFound", env });
  const connection =
    requested.connection ??
    (selected.connections.size === 1 ? selected.connections.keys().next().value : undefined);
  if (connection === undefined) return Result.fail({ _tag: "ConnectionRequired", env });
  const entry = selected.connections.get(connection);
  if (entry === undefined) return Result.fail({ _tag: "ConnectionNotFound", env });
  if (requested.db !== undefined) return Result.succeed({ env, connection, db: requested.db });
  const known =
    entry.refreshedAt === null
      ? []
      : [...new Set(entry.knownDatabases)].filter((database) => !systemDatabases.has(database));
  if (known.length !== 1 || known[0] === undefined)
    return Result.fail({ _tag: "DatabaseRequired", env, connection });
  return Result.succeed({ env, connection, db: known[0] });
}
