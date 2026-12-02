import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Catalog, readCatalog } from "./catalog.js";
import { updateCatalog } from "./catalog-write.js";
import { describeEnvironments } from "./discovery.js";
import { scriptMaximumTimeoutMs } from "./worker-protocol.js";

export const settingsLimits = {
  idleTimeoutMs: { minimum: 0, maximum: 2147483647 },
  poolIdleTimeoutMs: { minimum: 0, maximum: 2147483647 },
  scriptTimeoutMs: { minimum: 0, maximum: scriptMaximumTimeoutMs },
  historyLimit: { minimum: 10, maximum: 1000 },
} as const;
export const settingsApplication = {
  idleTimeoutMs: "next-server-start",
  poolIdleTimeoutMs: "next-server-start",
  scriptTimeoutMs: "next-script-without-timeout-override",
  historyEnabled: "next-submitted-operation",
  historyLimit: "next-submitted-operation",
  theme: "manager",
} as const;
const integer = (maximum: number) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum }));
const patchSchema = Schema.Struct({
  idleTimeoutMs: Schema.optionalKey(integer(settingsLimits.idleTimeoutMs.maximum)),
  poolIdleTimeoutMs: Schema.optionalKey(integer(settingsLimits.poolIdleTimeoutMs.maximum)),
  scriptTimeoutMs: Schema.optionalKey(integer(settingsLimits.scriptTimeoutMs.maximum)),
  historyEnabled: Schema.optionalKey(Schema.Boolean),
  historyLimit: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({
        minimum: settingsLimits.historyLimit.minimum,
        maximum: settingsLimits.historyLimit.maximum,
      })
    )
  ),
  theme: Schema.optionalKey(Schema.Literals(["system", "dark", "light"])),
});
export type SettingsPatch = typeof patchSchema.Type;
export type SettingsError = { readonly code: "SettingsInvalid"; readonly message: string };
const invalid = (): SettingsError => ({
  code: "SettingsInvalid",
  message:
    "Supply at least one supported setting: integer idleTimeoutMs 0-2147483647, integer poolIdleTimeoutMs 0-2147483647, integer scriptTimeoutMs 0-2147483547, boolean historyEnabled, integer historyLimit 10-1000, or theme system, dark or light. Unknown settings are rejected.",
});

function settingsView(catalog: Catalog) {
  return {
    settings: {
      idleTimeoutMs: catalog.settings.idleTimeoutMs,
      poolIdleTimeoutMs: catalog.settings.poolIdleTimeoutMs ?? 300000,
      scriptTimeoutMs: catalog.settings.scriptTimeoutMs,
      historyEnabled: catalog.settings.historyEnabled ?? true,
      historyLimit: catalog.settings.historyLimit ?? 1000,
      theme: catalog.settings.theme ?? "system",
    },
    limits: settingsLimits,
    applies: settingsApplication,
  };
}

/** Catalog-only reads; never inspect credentials or contact/start the daemon. */
export function getSettings(directory: string) {
  return readCatalog(directory).pipe(Effect.map(settingsView));
}

/** Merge only validated fields inside the existing catalog transaction. */
export function setSettings(directory: string, input: unknown, expectedRevision?: string) {
  return Effect.gen(function* () {
    const patch = yield* Schema.decodeUnknownEffect(patchSchema, { onExcessProperty: "error" })(
      input
    ).pipe(Effect.mapError(invalid));
    if (Object.keys(patch).length === 0) return yield* Effect.fail(invalid());
    const catalog = yield* updateCatalog(
      directory,
      (current) =>
        Effect.succeed({
          ...current,
          settings: { ...current.settings, ...patch },
        }),
      expectedRevision
    );
    return settingsView(catalog);
  });
}

/** A whitelisted management DTO. No stored URI, reference, token or credential status. */
export function configurationView(catalog: Catalog) {
  return {
    schemaVersion: catalog.schemaVersion,
    ...settingsView(catalog),
    environments: describeEnvironments(catalog),
  };
}

export function getConfiguration(directory: string) {
  return readCatalog(directory).pipe(Effect.map(configurationView));
}
