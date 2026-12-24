import {
  databaseChoices,
  ERRORS,
  type ErrorCode,
  type Databases as Names,
  RunnelError,
  type Target,
} from "../protocol.ts";
import { type Catalog, type Connection, get } from "./catalog.ts";

function fail(code: ErrorCode, hint: string): never {
  const text = `${ERRORS[code]} ${hint}`;
  throw new RunnelError(
    code,
    text.length > 950 ? `${text.slice(0, 950)}… Run runnel connection list for all choices.` : text
  );
}
function choose<T>(
  items: Record<string, T>,
  requested: string | undefined,
  level: "Environment" | "Connection"
) {
  const names = Object.keys(items);
  const key = requested ?? (names.length === 1 ? names[0] : undefined);
  const item = key && get(items, key);
  if (key && item) return { key, item };
  fail(
    requested ? `${level}NotFound` : `${level}Required`,
    names.length
      ? `${level}s: ${names.sort().join(", ")}.`
      : `There are no ${level.toLowerCase()}s yet. A person can add one with runnel ui.`
  );
}

export function chooseConnection(catalog: Catalog, target: Target) {
  const { key: env, item: group } = choose(catalog.environments, target.env, "Environment");
  const { key: connection, item } = choose(group.connections, target.connection, "Connection");
  return { env, connection, item };
}

/** Decides from the stored names alone. Undefined means the connection has to be asked. */
export function storedDatabase(
  { provider, knownDatabases: databases }: Connection,
  requested: string | undefined
) {
  const known =
    requested === undefined
      ? databaseChoices(provider, databases).length
      : databases.includes(requested);
  return known ? chooseDatabase(provider, { databases, truncated: false }, requested) : undefined;
}

/** Decides from what the connection just answered. Null means its user may not list databases. */
export function chooseDatabase(
  provider: string,
  names: Names | null,
  requested: string | undefined
) {
  if (requested !== undefined && (!names || names.truncated)) return requested;
  const all = names?.databases ?? [];
  const choices = requested === undefined ? databaseChoices(provider, all) : all;
  const only = requested ?? (choices.length === 1 ? choices[0] : undefined);
  if (only !== undefined && choices.includes(only)) return only;
  fail(
    requested === undefined ? "DatabaseRequired" : "DatabaseNotFound",
    choices.length
      ? `Databases: ${[...choices]
          .sort()
          .map((name) => JSON.stringify(name))
          .join(", ")}.`
      : names
        ? "This connection has no databases yet."
        : "This database user can't list them."
  );
}
