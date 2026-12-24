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
  recognize,
  type Settings,
} from "../protocol.ts";
import { missing, readText, replace } from "../shared/files.ts";
import { runtime } from "../shared/runtime.ts";
import { deleteCredential, storeCredential } from "./credentials.ts";
import { defaults, fields } from "./settings.ts";

export const name = S.String.check(
  S.isPattern(/^(?!__proto__$|constructor$|prototype$)[A-Za-z0-9_-]{1,64}$/)
);
/** Refuses a connection string pasted in place of a name, so it never comes back in a result. */
export const notConnectionString = S.makeFilter(
  (s: string) => !s.includes("://") && !recognize(s.trim())
);
/** What any database type allows. The provider refuses more. */
export const database = S.String.check(
  // biome-ignore lint/suspicious/noControlCharactersInRegex: \p{Cc} loads 2 MB of Unicode tables.
  S.isPattern(/^[^\0-\x1f\x7f-\x9f]{1,128}$/),
  notConnectionString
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

type Secret = Pick<Connection, "provider" | "secretRef">;
type Change<T> = { data: T; obsolete?: Secret[] };

/** Only the owner of the one permit can create a reference or make one obsolete. */
export function makeEditor(forget: (connection: Secret) => Effect.Effect<void>) {
  const writer = Semaphore.makeUnsafe(1);
  async function commit<T>(
    change: (
      catalog: Catalog,
      store: (uri: string) => Promise<string>
    ) => Change<T> | Promise<Change<T>>
  ) {
    const catalog = read();
    let created: string | undefined;
    try {
      const result = await change(catalog, async (uri) => (created = await storeCredential(uri)));
      // Never save what the next command could not read back.
      decode(catalog);
      const text = `${JSON.stringify(catalog, null, 2)}\n`;
      if (Buffer.byteLength(text) > LIMITS.messageBytes) throw new RunnelError("InputTooLarge");
      // A catalog kept elsewhere through a symlink stays there.
      const target = await realpath(path).catch(() => path);
      await replace(target, text).catch(() => {
        throw new RunnelError("CatalogUnavailable");
      });
      // Hand-edited catalogs can share one reference between connections.
      const used = new Set(
        Object.values(catalog.environments).flatMap((env) =>
          Object.values(env.connections).map((c) => c.secretRef)
        )
      );
      const unused = (result.obsolete ?? []).filter((c) => !used.has(c.secretRef));
      return { data: result.data, unused };
    } catch (error) {
      if (created) await deleteCredential(created).catch(() => {});
      throw error;
    }
  }
  return <T>(change: Parameters<typeof commit<T>>[0]) =>
    Effect.gen(function* () {
      const { data, unused } = yield* Effect.tryPromise({
        try: () => commit(change),
        catch: asRunnelError,
      });
      let warning: Failure | undefined;
      for (const connection of unused) {
        yield* forget(connection);
        yield* Effect.tryPromise(() => deleteCredential(connection.secretRef)).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              warning = { code: "CredentialLeftBehind", message: ERRORS.CredentialLeftBehind };
            })
          )
        );
      }
      return warning ? { data, warning } : { data };
    }).pipe(Effect.uninterruptible, writer.withPermit);
}
