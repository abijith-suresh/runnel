import { realpath } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  type ConnectionName,
  ERRORS,
  type Failure,
  LIMITS,
  RunnelError,
  type Settings,
} from "../protocol.ts";
import { missing, readText, replace } from "../shared/files.ts";
import { runtime } from "../shared/runtime.ts";
import { deleteCredential, storeCredential } from "./credentials.ts";
import { defaults, fields } from "./settings.ts";

export const name = S.String.check(
  S.isPattern(/^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,64}$/)
);
export const database = S.String.check(
  S.isPattern(/^[^\s/\\."$*<>:|?\0]{1,63}$/),
  S.makeFilter((s) => Buffer.byteLength(s) <= 63)
);
export const timestamp = S.String.check(S.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/));
const connection = S.Struct({
  provider: name,
  secretRef: S.String.check(S.isPattern(/^keyring:runnel\/[A-Za-z0-9_-]{1,128}$/)),
  host: S.optionalKey(S.String.check(S.isPattern(/^[^@/?\s]+$/))),
  knownDatabases: S.Array(database),
  refreshedAt: S.NullOr(timestamp),
});
const schema = S.Struct({
  schemaVersion: S.Literal(3),
  settings: S.Struct({
    ...fields,
    idleTimeoutMs: fields.idleTimeoutMs.schema,
    scriptTimeoutMs: fields.scriptTimeoutMs.schema,
  }),
  environments: S.Record(name, S.Struct({ connections: S.Record(name, connection) })),
});
export type Connection = typeof connection.Type;
type Environment = { connections: Record<string, Connection> };
export type Catalog = {
  schemaVersion: 3;
  settings: Settings;
  environments: Record<string, Environment>;
};

const path = join(runtime().home, "catalog.json");
const decode = S.decodeUnknownSync(schema, { onExcessProperty: "error" });
function read(): Catalog {
  let text: string;
  try {
    text = readText(path, LIMITS.messageBytes, false);
  } catch (error) {
    if (missing(error)) return { schemaVersion: 3, settings: { ...defaults }, environments: {} };
    throw new RunnelError(
      error instanceof RunnelError && error.code === "InputTooLarge"
        ? "CatalogInvalid"
        : "CatalogUnavailable"
    );
  }
  try {
    const catalog = decode(JSON.parse(text));
    return { ...catalog, settings: { ...defaults, ...catalog.settings } };
  } catch {
    throw new RunnelError("CatalogInvalid");
  }
}
export const asRunnelError = (error: unknown) => {
  if (error instanceof RunnelError) return error;
  throw error;
};
export const readCatalog = Effect.try({ try: read, catch: asRunnelError });

export function get<T>(items: Record<string, T>, key: string) {
  return Object.hasOwn(items, key) ? items[key] : undefined;
}
export function environment(catalog: Catalog, env: string) {
  const current = get(catalog.environments, env);
  if (!current) throw new RunnelError("EnvironmentNotFound");
  return current;
}
export function entry(
  catalog: Catalog,
  { env, connection }: ConnectionName,
  expected?: Connection
) {
  const group = get(catalog.environments, env);
  const current = group && get(group.connections, connection);
  if (
    expected &&
    (current?.secretRef !== expected.secretRef || current.provider !== expected.provider)
  )
    throw new RunnelError("ConnectionChanged");
  if (!current) throw new RunnelError(group ? "ConnectionNotFound" : "EnvironmentNotFound");
  return current;
}
export function rename<T>(items: Record<string, T>, from: string, to: string, item: T) {
  if (from === to) return;
  if (Object.hasOwn(items, to)) throw new RunnelError("NameTaken");
  items[to] = item;
  delete items[from];
}

type Change<T> = { data: T; obsolete?: string[] };
const writer = Semaphore.makeUnsafe(1);

// Only the owner of this permit can create a reference or make one obsolete.
export function edit<T>(
  change: (
    catalog: Catalog,
    store: (uri: string) => Promise<string>
  ) => Change<T> | Promise<Change<T>>
) {
  return writer.withPermit(
    Effect.uninterruptible(
      Effect.tryPromise({
        try: async () => {
          const catalog = read();
          let created: string | undefined;
          let result: Change<T>;
          try {
            result = await change(catalog, async (uri) => (created = await storeCredential(uri)));
            const text = `${JSON.stringify(catalog, null, 2)}\n`;
            if (Buffer.byteLength(text) > LIMITS.messageBytes)
              throw new RunnelError("InputTooLarge");
            // A catalog kept elsewhere through a symlink stays there.
            const target = await realpath(path).catch(() => path);
            await replace(target, text).catch(() => {
              throw new RunnelError("CatalogUnavailable");
            });
          } catch (error) {
            if (created) await deleteCredential(created).catch(() => {});
            throw error;
          }
          const { data, obsolete = [] } = result;
          let warning: Failure | undefined;
          if (obsolete.length) {
            // Hand-edited catalogs can share one reference between connections.
            const used = new Set(
              Object.values(catalog.environments).flatMap((env) =>
                Object.values(env.connections).map((c) => c.secretRef)
              )
            );
            for (const ref of new Set(obsolete))
              if (!used.has(ref)) {
                try {
                  await deleteCredential(ref);
                } catch {
                  warning = { code: "CredentialLeftBehind", message: ERRORS.CredentialLeftBehind };
                }
              }
          }
          return warning ? { data, warning } : { data };
        },
        catch: asRunnelError,
      })
    )
  );
}
