import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, isCatalogName, readCatalog } from "./catalog.js";
import { updateCatalog } from "./catalog-write.js";
import type { ErrorCode } from "./error-codes.js";
import { mongoRegistration } from "./providers/mongodb/connection.js";
import type { RegistrationProvider } from "./providers/provider.js";
import { credentialStore } from "./secrets.js";
import { PromptError, type SetupPrompt, terminalPrompt } from "./setup-prompt.js";

type Registration = {
  readonly env: string;
  readonly connection: string;
  readonly uri: string;
};
type RegistrationError = { readonly code: ErrorCode; readonly message: string };
const invalidNames = () => ({
  code: "RegistrationInvalid" as const,
  message: "Use valid environment and connection names.",
});
const conflict = () => ({
  code: "ConnectionNameConflict" as const,
  message:
    "A connection with this name already exists. Run runnel ls to see registered connections.",
});
const shippedProviders: readonly RegistrationProvider[] = [mongoRegistration];

export function validateConnection(
  uri: string,
  providers = shippedProviders
): Effect.Effect<string, RegistrationError> {
  return Effect.gen(function* () {
    if (!uri || Buffer.byteLength(uri, "utf8") > 16384)
      return yield* Effect.fail({
        code: "SecretInvalid" as const,
        message: "Enter a connection string of at most 16 KiB.",
      });
    const scheme = uri.match(/^([a-z][a-z\d+.-]*):\/\//i)?.[1]?.toLowerCase();
    const provider = providers.find(
      (item) => scheme !== undefined && item.schemes.includes(scheme)
    );
    if (!provider)
      return yield* Effect.fail({
        code: "ConnectionInvalid" as const,
        message: "Use a supported connection string scheme: mongodb or mongodb+srv.",
      });
    return yield* Effect.try({
      try: () => {
        provider.validateConnection(uri);
        return provider.name;
      },
      catch: () => ({
        code: "ConnectionInvalid" as const,
        message: "Enter a valid connection string.",
      }),
    });
  });
}

/** Display host for a validated connection string, or undefined when it cannot be read. */
export function connectionHost(uri: string, providers = shippedProviders): string | undefined {
  const scheme = uri.match(/^([a-z][a-z\d+.-]*):\/\//i)?.[1]?.toLowerCase();
  const provider = providers.find((item) => scheme !== undefined && item.schemes.includes(scheme));
  try {
    const host = provider?.host?.(uri);
    return host && !/[@/?\s]/.test(host) && host.length <= 512 ? host : undefined;
  } catch {
    return undefined;
  }
}

function registrationEnvironment(
  catalog: Catalog,
  input: Omit<Registration, "uri">
): Effect.Effect<Catalog["environments"][string], RegistrationError> {
  const current = Object.hasOwn(catalog.environments, input.env)
    ? catalog.environments[input.env]!
    : { connections: {} };
  return Object.hasOwn(current.connections, input.connection)
    ? Effect.fail(conflict())
    : Effect.succeed(current);
}

/** Save an OS credential and commit its reference. Recheck names under the catalog lock. */
export function registerConnection(
  directory: string,
  input: Registration,
  secrets = credentialStore(),
  expectedRevision?: string
) {
  return Effect.gen(function* () {
    if (![input.env, input.connection].every(isCatalogName))
      return yield* Effect.fail(invalidNames());
    yield* registrationEnvironment(yield* readCatalog(directory), input);
    const provider = yield* validateConnection(input.uri);
    return yield* secrets.withStored(input.uri, (reference) =>
      updateCatalog(
        directory,
        (catalog) =>
          registrationEnvironment(catalog, input).pipe(
            Effect.map((current) => ({
              ...catalog,
              environments: {
                ...catalog.environments,
                [input.env]: {
                  ...current,
                  connections: {
                    ...current.connections,
                    [input.connection]: {
                      provider,
                      secretRef: reference,
                      knownDatabases: [],
                      refreshedAt: null,
                    },
                  },
                },
              },
            }))
          ),
        expectedRevision
      ).pipe(Effect.map(() => ({ env: input.env, connection: input.connection, provider })))
    );
  });
}

export function registerEnvironment(
  directory: string,
  input: { readonly env: string; readonly uri: string },
  secrets = credentialStore(),
  expectedRevision?: string
) {
  return registerConnection(
    directory,
    { ...input, connection: "primary" },
    secrets,
    expectedRevision
  );
}

export async function addConnection(
  directory: string,
  env: string,
  name?: string,
  suppliedPrompt?: SetupPrompt,
  secrets = credentialStore()
) {
  const input = {
    env,
    connection: name ?? "primary",
  };
  try {
    if (![env, input.connection].every(isCatalogName))
      return { ok: false as const, error: invalidNames() };
    const current = await Effect.runPromise(
      readCatalog(directory).pipe(
        Effect.flatMap((catalog) => registrationEnvironment(catalog, input)),
        Effect.result
      )
    );
    if (Result.isFailure(current)) return { ok: false as const, error: current.failure };
    const prompt = suppliedPrompt ?? terminalPrompt();
    const uri = await prompt.ask("Connection string (hidden)", { hidden: true });
    const saved = await Effect.runPromise(
      registerConnection(directory, { ...input, uri }, secrets).pipe(Effect.result)
    );
    return Result.isFailure(saved)
      ? { ok: false as const, error: saved.failure }
      : { ok: true as const, data: saved.success };
  } catch (error) {
    if (error instanceof PromptError) {
      const message =
        error.code === "PromptTerminalRequired"
          ? "runnel add requires an interactive terminal for the hidden connection string prompt."
          : error.code === "PromptInputTooLong"
            ? "The connection string exceeds the 16 KiB limit."
            : "Connection registration cancelled.";
      return { ok: false as const, error: { code: error.code, message } };
    }
    return {
      ok: false as const,
      error: {
        code: "RegistrationUnavailable" as const,
        message: "Cannot register the connection.",
      },
    };
  }
}
