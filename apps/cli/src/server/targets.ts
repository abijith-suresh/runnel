import * as Effect from "effect/Effect";
import { ERRORS, type ErrorCode, RunnelError, type Target } from "../protocol.ts";
import { asRunnelError, type Catalog, get } from "./catalog.ts";

function fail(code: ErrorCode, hint: string): never {
  const text = `${ERRORS[code]} ${hint}`;
  throw new RunnelError(
    code,
    text.length > 950 ? `${text.slice(0, 950)}… Run runnel ls for all choices.` : text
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
      : `No ${level.toLowerCase()}s are registered.`
  );
}

export function resolve(catalog: Catalog, target: Target) {
  return Effect.try({
    try: () => {
      const { key: env, item: group } = choose(catalog.environments, target.env, "Environment");
      const { key: connection, item } = choose(group.connections, target.connection, "Connection");
      const names = [...new Set(item.knownDatabases)];
      const choices =
        target.db === undefined
          ? names.filter((n) => !["admin", "local", "config"].includes(n))
          : names;
      const db = target.db ?? (choices.length === 1 ? choices[0] : undefined);
      if (!db || !choices.includes(db)) {
        const hint = choices.length
          ? `Known databases: ${choices
              .sort()
              .map((d) => JSON.stringify(d))
              .join(", ")}.`
          : !item.refreshedAt && !names.length
            ? "Database choices are unknown. Run runnel ls --refresh."
            : "No matching databases are cached. Run runnel ls --refresh.";
        fail(target.db === undefined ? "DatabaseRequired" : "DatabaseNotFound", hint);
      }
      return { env, connection, db, provider: item.provider, secretRef: item.secretRef };
    },
    catch: asRunnelError,
  });
}
