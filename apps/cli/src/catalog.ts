import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { errorRegistry } from "./error-codes.js";
import { isMissing, readBoundedFile, UnreadableFile } from "./files.js";

const namePattern = /^[A-Za-z0-9_-]{1,64}$/;
const databasePattern = /^[^\s/\\."$*<>:|?\0]{1,63}$/;
export const isCatalogName = (value: string): boolean =>
  namePattern.test(value) && !["__proto__", "constructor", "prototype"].includes(value);
export const isDatabaseName = (value: string): boolean =>
  databasePattern.test(value) && Buffer.byteLength(value, "utf8") <= 63;

const name = Schema.String.check(Schema.isPattern(namePattern));
const connection = Schema.Struct({
  provider: name,
  refreshedAt: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/))
  ),
  knownDatabases: Schema.Array(Schema.String.check(Schema.isPattern(databasePattern))),
  secretRef: Schema.String.check(Schema.isPattern(/^keyring:runnel\/[A-Za-z0-9_-]{1,128}$/)),
});
const timeout = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: 2147483647 })
);
const settings = Schema.Struct({
  idleTimeoutMs: timeout,
  poolIdleTimeoutMs: Schema.optionalKey(timeout),
  scriptTimeoutMs: timeout,
  historyEnabled: Schema.optionalKey(Schema.Boolean),
  historyLimit: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 10, maximum: 1000 }))
  ),
  theme: Schema.optionalKey(Schema.Literals(["system", "dark", "light"])),
});
const catalogSchema = Schema.Struct({
  schemaVersion: Schema.Literal(3),
  settings,
  environments: Schema.Record(
    name,
    Schema.Struct({
      connections: Schema.Record(name, connection),
    })
  ),
});

/** CLI-owned persisted configuration. Core still accepts only supplied names. */
export type Catalog = typeof catalogSchema.Type;
export type CatalogError = {
  readonly code: "CatalogInvalid" | "CatalogUnavailable" | "CatalogSetupRequired";
  readonly message: string;
};

export const catalogSetupMessage = errorRegistry.CatalogSetupRequired.message;

const invalid = (): CatalogError => ({
  code: "CatalogInvalid",
  message:
    "The catalog is invalid or uses an unsupported schema. Check its names and credential references.",
});

export const emptyCatalog = (): Catalog => ({
  schemaVersion: 3,
  settings: { idleTimeoutMs: 1800000, scriptTimeoutMs: 300000 },
  environments: {},
});

export function decodeCatalog(input: unknown): Effect.Effect<Catalog, CatalogError> {
  return Effect.gen(function* () {
    if (
      typeof input === "object" &&
      input !== null &&
      "schemaVersion" in input &&
      (input.schemaVersion === 1 || input.schemaVersion === 2)
    )
      return yield* Effect.fail<CatalogError>({
        code: "CatalogSetupRequired",
        message:
          "This catalog uses an older format. Move it aside and set up again with runnel add.",
      });
    const catalog = yield* Schema.decodeUnknownEffect(catalogSchema, { onExcessProperty: "error" })(
      input
    ).pipe(Effect.mapError(invalid));
    for (const [envName, env] of Object.entries(catalog.environments)) {
      if (![envName, ...Object.keys(env.connections)].every(isCatalogName))
        return yield* Effect.fail(invalid());
      for (const entry of Object.values(env.connections)) {
        if (!isCatalogName(entry.provider) || !entry.knownDatabases.every(isDatabaseName))
          return yield* Effect.fail(invalid());
      }
    }
    return catalog;
  });
}

/** A missing catalog is empty. Invalid files fail without exposing their contents. */
export function readCatalog(directory: string): Effect.Effect<Catalog, CatalogError> {
  return Effect.gen(function* () {
    const input = yield* Effect.tryPromise({
      try: async () => {
        let bytes: Buffer;
        try {
          bytes = await readBoundedFile(join(directory, "catalog.json"), 1024 * 1024);
        } catch (error) {
          if (isMissing(error)) return emptyCatalog();
          throw error;
        }
        try {
          // Keep any BOM so JSON.parse retains its existing rejection behavior.
          const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          return JSON.parse(text) as unknown;
        } catch {
          throw new UnreadableFile("unsafe");
        }
      },
      catch: (error): CatalogError =>
        error instanceof UnreadableFile
          ? invalid()
          : { code: "CatalogUnavailable", message: "Cannot read the Runnel catalog." },
    });
    return yield* decodeCatalog(input);
  });
}

/** Reads the catalog at a Promise boundary, keeping the typed failure. */
export function catalogSnapshot(directory: string) {
  return Effect.runPromise(readCatalog(directory).pipe(Effect.result));
}
