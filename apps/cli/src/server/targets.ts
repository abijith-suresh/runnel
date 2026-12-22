import {
  ERRORS,
  type ErrorCode,
  type Databases as Names,
  RunnelError,
  type Target,
} from "../protocol.ts";
import { type Catalog, get } from "./catalog.ts";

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

const system = new Set(["admin", "config", "local"]);
const candidates = (names: readonly string[], requested: string | undefined) =>
  requested === undefined ? names.filter((name) => !system.has(name)) : names;

/** Decides from the stored names alone. Undefined means the connection has to be asked. */
export function storedDatabase(names: readonly string[], requested: string | undefined) {
  const choices = candidates(names, requested);
  if (requested !== undefined) return choices.includes(requested) ? requested : undefined;
  return choices.length
    ? chooseDatabase({ databases: names, truncated: false }, requested)
    : undefined;
}

/** Decides from what the connection just answered. Null means its user may not list databases. */
export function chooseDatabase(names: Names | null, requested: string | undefined) {
  if (requested !== undefined && (!names || names.truncated)) return requested;
  const choices = candidates(names?.databases ?? [], requested);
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
