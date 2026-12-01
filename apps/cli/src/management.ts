import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, isCatalogName, isDatabaseName, readCatalog } from "./catalog.js";
import { acquireCatalogLock, updateCatalog } from "./catalog-write.js";
import { executeWithDaemon } from "./daemon-client.js";
import { validateConnection } from "./registration.js";
import { credentialStore } from "./secrets.js";
import { PromptError, type SetupPrompt, terminalPrompt } from "./setup-prompt.js";

export type ManagementError = { readonly code: string; readonly message: string };
export type ManagementWarning = {
  readonly code: "SecretCleanupFailed";
  readonly message: string;
};
export type ManagementResult<A> =
  | { readonly ok: true; readonly data: A; readonly warning?: ManagementWarning }
  | { readonly ok: false; readonly error: ManagementError };
export type ConnectionTarget = { readonly env: string; readonly connection: string };
type Secrets = ReturnType<typeof credentialStore>;
type Environment = Catalog["environments"][string];

const messages = {
  ManagementInvalid: "Use valid environment, connection and database names.",
  ManagementUnavailable: "Cannot complete the catalog operation.",
  EnvironmentNotFound: "The named environment is not configured.",
  ConnectionNotFound: "The named connection is not configured in this environment.",
  ConnectionChanged: "The connection changed. Retry with its current registration.",
  SecretInvalid: "The connection URI is empty or exceeds the 16 KiB input limit.",
  AuthenticationFailed:
    "MongoDB rejected the replacement credentials. The connection was not changed.",
  ConnectionInvalid: "The replacement MongoDB connection string is invalid.",
  DatabaseUnavailable: "Cannot reach MongoDB. Check the replacement connection and retry.",
  DatabaseTimedOut: "MongoDB exceeded its operation deadline. The connection was not changed.",
  InspectionFailed: "Cannot check the replacement connection. The connection was not changed.",
} as const;
const error = (code: keyof typeof messages): ManagementError => ({ code, message: messages[code] });
const cleanupWarning = (): ManagementWarning => ({
  code: "SecretCleanupFailed",
  message:
    "The catalog change was saved, but an obsolete credential could not be removed from OS storage.",
});

function environment(catalog: Catalog, env: string) {
  const value = Object.hasOwn(catalog.environments, env) ? catalog.environments[env] : undefined;
  return value ? Effect.succeed(value) : Effect.fail(error("EnvironmentNotFound"));
}

function connectionIn(env: Environment, name: string) {
  const value = Object.hasOwn(env.connections, name) ? env.connections[name] : undefined;
  return value ? Effect.succeed(value) : Effect.fail(error("ConnectionNotFound"));
}

function updateEnvironment<E>(
  directory: string,
  name: string,
  update: (current: Environment) => Effect.Effect<Environment, E>,
  expectedRevision?: string
) {
  return updateCatalog(
    directory,
    (catalog) =>
      Effect.gen(function* () {
        const current = yield* environment(catalog, name);
        const next = yield* update(current);
        return { ...catalog, environments: { ...catalog.environments, [name]: next } };
      }),
    expectedRevision
  );
}

async function run<A>(action: Effect.Effect<A, ManagementError>): Promise<ManagementResult<A>> {
  try {
    const result = await Effect.runPromise(action.pipe(Effect.result));
    return Result.isFailure(result)
      ? { ok: false, error: result.failure }
      : { ok: true, data: result.success };
  } catch {
    return { ok: false, error: error("ManagementUnavailable") };
  }
}

/** Cleanup uses the writer's lock without putting vault side effects in its pure updater. */
async function cleanObsoleteSecret(
  directory: string,
  reference: string,
  secrets: Secrets
): Promise<ManagementWarning | undefined> {
  try {
    const cleaned = await Effect.runPromise(
      Effect.acquireUseRelease(
        Effect.tryPromise({
          try: () => acquireCatalogLock(directory),
          catch: () => error("ManagementUnavailable"),
        }),
        (owner) =>
          Effect.gen(function* () {
            const catalog = yield* readCatalog(owner.directory);
            const referenced = Object.values(catalog.environments).some((env) =>
              Object.values(env.connections).some((item) => item.secretRef === reference)
            );
            if (referenced) return;
            if (owner.state.compromised) return yield* Effect.fail(error("ManagementUnavailable"));
            yield* secrets.remove(reference);
          }),
        (owner) =>
          Effect.tryPromise({
            try: () => owner.release(),
            catch: () => error("ManagementUnavailable"),
          })
      ).pipe(Effect.uninterruptible, Effect.result)
    );
    return Result.isFailure(cleaned) ? cleanupWarning() : undefined;
  } catch {
    return cleanupWarning();
  }
}

export async function removeConnection(
  directory: string,
  input: ConnectionTarget,
  secrets: Secrets = credentialStore(),
  expectedRevision?: string
): Promise<ManagementResult<ConnectionTarget>> {
  let obsolete: string | undefined;
  const result = await run(
    Effect.gen(function* () {
      if (![input.env, input.connection].every(isCatalogName))
        return yield* Effect.fail(error("ManagementInvalid"));
      yield* updateEnvironment(
        directory,
        input.env,
        (current) =>
          Effect.gen(function* () {
            const connection = yield* connectionIn(current, input.connection);
            const connections = { ...current.connections };
            delete connections[input.connection];
            obsolete = connection.secretRef;
            const next = { ...current, connections };
            if (next.defaultConnection === input.connection) {
              const remaining = Object.keys(connections);
              const promoted = remaining.length === 1 ? remaining[0] : undefined;
              if (promoted === undefined) delete next.defaultConnection;
              else next.defaultConnection = promoted;
            }
            return next;
          }),
        expectedRevision
      );
      return { env: input.env, connection: input.connection };
    })
  );
  if (!result.ok || !obsolete) return result;
  const warning = await cleanObsoleteSecret(directory, obsolete, secrets);
  return warning ? { ...result, warning } : result;
}

export async function removeEnvironment(
  directory: string,
  env: string,
  secrets: Secrets = credentialStore()
): Promise<ManagementResult<{ env: string }>> {
  let obsolete: readonly string[] = [];
  const result = await run(
    Effect.gen(function* () {
      if (!isCatalogName(env)) return yield* Effect.fail(error("ManagementInvalid"));
      yield* updateCatalog(directory, (catalog) =>
        Effect.gen(function* () {
          const current = yield* environment(catalog, env);
          obsolete = [
            ...new Set(Object.values(current.connections).map((entry) => entry.secretRef)),
          ];
          const environments = { ...catalog.environments };
          delete environments[env];
          return { ...catalog, environments };
        })
      );
      return { env };
    })
  );
  if (!result.ok) return result;
  let warning: ManagementWarning | undefined;
  for (const reference of obsolete)
    warning = (await cleanObsoleteSecret(directory, reference, secrets)) ?? warning;
  return warning ? { ...result, warning } : result;
}

export async function setDefaultDatabase(
  directory: string,
  input: { readonly env: string; readonly connection?: string; readonly database: string }
): Promise<ManagementResult<ConnectionTarget & { readonly database: string }>> {
  return run(
    Effect.gen(function* () {
      if (
        !isCatalogName(input.env) ||
        (input.connection !== undefined && !isCatalogName(input.connection)) ||
        !isDatabaseName(input.database)
      )
        return yield* Effect.fail(error("ManagementInvalid"));
      let selected: string | undefined;
      yield* updateEnvironment(directory, input.env, (current) =>
        Effect.gen(function* () {
          const name = input.connection ?? current.defaultConnection;
          if (name === undefined)
            return yield* Effect.fail({
              code: "ConnectionRequired",
              message:
                "Specify a connection with -c or set a default with runnel connection default.",
            });
          const connection = yield* connectionIn(current, name);
          selected = name;
          return {
            ...current,
            connections: {
              ...current.connections,
              [name]: { ...connection, defaultDatabase: input.database },
            },
          };
        })
      );
      return { env: input.env, connection: selected!, database: input.database };
    })
  );
}

/** Changes target selection only; credentials and physical databases are untouched. */
export async function defaultConnection(
  directory: string,
  input: ConnectionTarget,
  expectedRevision?: string
): Promise<ManagementResult<ConnectionTarget>> {
  return run(
    Effect.gen(function* () {
      if (![input.env, input.connection].every(isCatalogName))
        return yield* Effect.fail(error("ManagementInvalid"));
      yield* updateEnvironment(
        directory,
        input.env,
        (current) =>
          Effect.gen(function* () {
            yield* connectionIn(current, input.connection);
            return { ...current, defaultConnection: input.connection };
          }),
        expectedRevision
      );
      return { env: input.env, connection: input.connection };
    })
  );
}

type Inspection = { readonly ok: true } | { readonly ok: false; readonly error: ManagementError };
type RotationDependencies = {
  readonly secrets?: Secrets;
  readonly inspect?: (uri: string, signal?: AbortSignal) => Promise<Inspection>;
  readonly signal?: AbortSignal;
  readonly expectedRevision?: string;
};

function connectionSnapshot(directory: string, input: ConnectionTarget) {
  return run(
    Effect.gen(function* () {
      if (![input.env, input.connection].every(isCatalogName))
        return yield* Effect.fail(error("ManagementInvalid"));
      const catalog = yield* readCatalog(directory);
      return yield* connectionIn(yield* environment(catalog, input.env), input.connection);
    })
  );
}
const cancelledRotation = (): ManagementResult<ConnectionTarget> => ({
  ok: false,
  error: {
    code: "OperationCancelled",
    message: "Connection rotation cancelled before the catalog change.",
  },
});

async function replaceCredential(
  directory: string,
  input: ConnectionTarget,
  uri: string,
  expected: Environment["connections"][string],
  dependencies: RotationDependencies
): Promise<ManagementResult<ConnectionTarget>> {
  if (dependencies.signal?.aborted) return cancelledRotation();
  if (!uri || Buffer.byteLength(uri, "utf8") > 16384)
    return { ok: false, error: error("SecretInvalid") };
  const parsed = await run(validateConnection(uri));
  if (!parsed.ok) return parsed;
  if (parsed.data.provider !== expected.provider)
    return { ok: false, error: error("ConnectionInvalid") };
  const inspected = await (dependencies.inspect
    ? dependencies.inspect(uri, dependencies.signal)
    : executeWithDaemon(
        directory,
        { operation: "inspect", uri, testOnly: true },
        dependencies.signal
      ));
  if (dependencies.signal?.aborted) return cancelledRotation();
  if (!inspected.ok && inspected.error.code !== "PermissionDenied") {
    const code = inspected.error.code;
    return {
      ok: false,
      error: error(
        code === "AuthenticationFailed" ||
          code === "ConnectionInvalid" ||
          code === "DatabaseUnavailable" ||
          code === "DatabaseTimedOut"
          ? code
          : "InspectionFailed"
      ),
    };
  }
  const secrets = dependencies.secrets ?? credentialStore();
  const saved = await run(
    secrets.withStored(uri, (reference) =>
      updateEnvironment(
        directory,
        input.env,
        (current) =>
          Effect.gen(function* () {
            const connection = yield* connectionIn(current, input.connection);
            if (
              connection.secretRef !== expected.secretRef ||
              connection.defaultDatabase !== expected.defaultDatabase
            )
              return yield* Effect.fail(error("ConnectionChanged"));
            const defaultDatabase = parsed.data.defaultDatabase ?? connection.defaultDatabase;
            return {
              ...current,
              connections: {
                ...current.connections,
                [input.connection]: {
                  provider: connection.provider,
                  secretRef: reference,
                  knownDatabases: [],
                  refreshedAt: null,
                  ...(defaultDatabase === undefined ? {} : { defaultDatabase }),
                },
              },
            };
          }),
        dependencies.expectedRevision
      ).pipe(Effect.map(() => ({ env: input.env, connection: input.connection })))
    )
  );
  if (!saved.ok) return saved;
  // Once committed, cleanup cannot turn success into an apparent safe-to-retry failure.
  const warning = await cleanObsoleteSecret(directory, expected.secretRef, secrets);
  return warning ? { ...saved, warning } : saved;
}

/** Shared human credential replacement operation. No prompt or raw catalog result. */
export async function replaceConnectionCredential(
  directory: string,
  input: ConnectionTarget & { readonly uri: string },
  dependencies: RotationDependencies = {}
): Promise<ManagementResult<ConnectionTarget>> {
  if (dependencies.signal?.aborted) return cancelledRotation();
  const loaded = await connectionSnapshot(directory, input);
  if (!loaded.ok) return loaded;
  try {
    return await replaceCredential(
      directory,
      { env: input.env, connection: input.connection },
      input.uri,
      loaded.data,
      dependencies
    );
  } catch {
    return dependencies.signal?.aborted
      ? cancelledRotation()
      : { ok: false, error: error("ManagementUnavailable") };
  }
}

/** Terminal adapter pins the same snapshot before asking for the replacement URI. */
export async function rotateConnection(
  directory: string,
  input: ConnectionTarget,
  suppliedPrompt?: SetupPrompt,
  dependencies: RotationDependencies = {}
): Promise<ManagementResult<ConnectionTarget>> {
  const loaded = await connectionSnapshot(directory, input);
  if (!loaded.ok) return loaded;
  try {
    const prompt = suppliedPrompt ?? terminalPrompt();
    prompt.write(`Rotate connection ${input.connection} in environment ${input.env}.\n`);
    const uri = await prompt.ask("Replacement connection string", { hidden: true });
    return await replaceCredential(directory, input, uri, loaded.data, {
      ...dependencies,
      inspect: (value) =>
        prompt.progress<Inspection>("Checking connection…", (signal) =>
          dependencies.inspect
            ? dependencies.inspect(value, signal)
            : executeWithDaemon(
                directory,
                { operation: "inspect", uri: value, testOnly: true },
                signal
              )
        ),
    });
  } catch (cause) {
    if (cause instanceof PromptError)
      return {
        ok: false,
        error: {
          code: cause.code,
          message:
            cause.code === "PromptTerminalRequired"
              ? "Connection rotation requires interactive stdin and stderr terminals. Credentials cannot be supplied through arguments or piped input."
              : cause.code === "PromptInputTooLong"
                ? "Rotation input exceeds the 16 KiB limit. The connection was not changed."
                : "Connection rotation cancelled. The connection was not changed.",
        },
      };
    return { ok: false, error: error("ManagementUnavailable") };
  }
}

/** Explicit registered-connection access. Requests contain names, never a stored URI/reference. */
export async function inspectConnection(
  directory: string,
  input: ConnectionTarget,
  discover = false,
  signal?: AbortSignal,
  execute = executeWithDaemon
): Promise<
  ManagementResult<{ readonly databases: readonly string[]; readonly truncated: boolean }>
> {
  if (signal?.aborted)
    return {
      ok: false,
      error: { code: "OperationCancelled", message: "Connection inspection cancelled." },
    };
  const loaded = await connectionSnapshot(directory, input);
  if (!loaded.ok) return loaded;
  try {
    const result = await execute(
      directory,
      {
        operation: "inspectConnection",
        env: input.env,
        connection: input.connection,
        ...(discover ? {} : { testOnly: true }),
      },
      signal
    );
    if (!result.ok) return result;
    if (!("databases" in result.data)) return { ok: false, error: error("InspectionFailed") };
    const { databases, truncated } = result.data;
    const saved = await run(
      updateEnvironment(directory, input.env, (current) =>
        Effect.gen(function* () {
          const connection = yield* connectionIn(current, input.connection);
          if (connection.secretRef !== loaded.data.secretRef)
            return yield* Effect.fail(error("ConnectionChanged"));
          return {
            ...current,
            connections: {
              ...current.connections,
              [input.connection]: {
                ...connection,
                knownDatabases: [...new Set(databases)].sort(),
                refreshedAt: new Date().toISOString(),
              },
            },
          };
        })
      )
    );
    return saved.ok ? { ok: true, data: { databases, truncated } } : saved;
  } catch {
    return { ok: false, error: error("InspectionFailed") };
  }
}
