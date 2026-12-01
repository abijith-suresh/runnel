import * as Result from "effect/Result";

export interface ConnectionTargetRequest {
  readonly env?: string;
  readonly db?: string;
  readonly connection?: string;
}

export interface EnvironmentTargets {
  readonly defaultConnection?: string;
  readonly connections: ReadonlyMap<string, { readonly defaultDatabase?: string }>;
}

export interface ConnectionTarget {
  readonly env: string;
  readonly connection: string;
  readonly db: string;
}

export type ConnectionSelectionError =
  | { readonly _tag: "EnvironmentRequired" }
  | { readonly _tag: "EnvironmentNotFound"; readonly env: string }
  | { readonly _tag: "ConnectionRequired"; readonly env: string }
  | { readonly _tag: "ConnectionNotFound"; readonly env: string }
  | { readonly _tag: "DatabaseRequired"; readonly env: string };

/** Resolve a pinned catalog by name. The database cache never restricts targeting. */
export function resolveConnectionTarget(
  available: ReadonlyMap<string, EnvironmentTargets>,
  requested: ConnectionTargetRequest
): Result.Result<ConnectionTarget, ConnectionSelectionError> {
  const { env } = requested;
  if (env === undefined) return Result.fail({ _tag: "EnvironmentRequired" });
  const selected = available.get(env);
  if (selected === undefined) return Result.fail({ _tag: "EnvironmentNotFound", env });
  const connection = requested.connection ?? selected.defaultConnection;
  if (connection === undefined) return Result.fail({ _tag: "ConnectionRequired", env });
  const entry = selected.connections.get(connection);
  if (entry === undefined) return Result.fail({ _tag: "ConnectionNotFound", env });
  const db = requested.db ?? entry.defaultDatabase;
  if (db === undefined) return Result.fail({ _tag: "DatabaseRequired", env });
  return Result.succeed({ env, connection, db });
}
