import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { type Catalog, readCatalog } from "./catalog.js";
import { catalogRevision } from "./catalog-write.js";
import { type daemonCommand, executeWithDaemon } from "./daemon-client.js";
import { readHistory } from "./history.js";
import * as management from "./management.js";
import { connectionHost, registerConnection } from "./registration.js";
import { credentialStore } from "./secrets.js";
import { configurationView, setSettings } from "./settings.js";
import { type BrowseRequest, browseError, browseOperation, browseResult } from "./ui-browse.js";
import { type ManagerOperation, managerError } from "./ui-protocol.js";

export type ManagerDependencies = {
  readonly secrets?: ReturnType<typeof credentialStore>;
  readonly execute?: typeof executeWithDaemon;
  /** Runs a browser read without recording it in history. Defaults to execute. */
  readonly read?: typeof executeWithDaemon;
  readonly status?: () => ReturnType<typeof daemonCommand>;
  /** Stops the whole background server. Defaults to the IPC stop command. */
  readonly stopServer?: () => Promise<unknown>;
};
type TestOutcome = { readonly ok: true } | { readonly ok: false; readonly code: string };

/**
 * What the manager remembers about connections while it runs, keyed by credential reference
 * so renames keep it and a replaced credential starts fresh. Never holds a connection string.
 */
export function createManagerMemory() {
  return { hosts: new Map<string, string | null>(), tests: new Map<string, TestOutcome>() };
}
export type ManagerMemory = ReturnType<typeof createManagerMemory>;

function secretRef(catalog: Catalog, env: string, connection: string) {
  const environment = Object.hasOwn(catalog.environments, env)
    ? catalog.environments[env]
    : undefined;
  return environment && Object.hasOwn(environment.connections, connection)
    ? environment.connections[connection]?.secretRef
    : undefined;
}
async function currentRef(directory: string, env: string, connection: string) {
  const catalog = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
  return Result.isSuccess(catalog) ? secretRef(catalog.success, env, connection) : undefined;
}
async function readHost(
  reference: string,
  memory: ManagerMemory,
  secrets: ReturnType<typeof credentialStore>
) {
  if (memory.hosts.has(reference)) return memory.hosts.get(reference) ?? null;
  const read = await Effect.runPromise(
    secrets.read(reference).pipe(Effect.timeout("3 seconds"), Effect.result)
  );
  const host = Result.isSuccess(read) ? (connectionHost(read.success) ?? null) : null;
  memory.hosts.set(reference, host);
  return host;
}

/** Catalog view for the UI: names, providers, hosts and test state. No string or reference. */
export async function managerConfiguration(
  directory: string,
  memory: ManagerMemory = createManagerMemory(),
  secrets: ReturnType<typeof credentialStore> = credentialStore()
) {
  const catalog = await Effect.runPromise(readCatalog(directory).pipe(Effect.result));
  if (Result.isFailure(catalog))
    return { ok: false as const, error: managerError(catalog.failure.code) };
  const view = configurationView(catalog.success);
  const environments = [];
  for (const env of view.environments) {
    const connections = [];
    for (const connection of env.connections) {
      const reference = secretRef(catalog.success, env.name, connection.name) ?? "";
      const test = memory.tests.get(reference);
      connections.push({
        name: connection.name,
        provider: connection.provider,
        knownDatabases: connection.knownDatabases,
        host: reference ? await readHost(reference, memory, secrets) : null,
        status: test
          ? test.ok
            ? { state: "ok" as const }
            : { state: "failed" as const, error: managerError(test.code) }
          : { state: connection.refreshedAt === null ? ("untested" as const) : ("ok" as const) },
      });
    }
    environments.push({ name: env.name, connections });
  }
  return {
    ok: true as const,
    data: {
      settings: view.settings,
      limits: view.limits,
      environments,
      revision: catalogRevision(catalog.success),
    },
  };
}

/** Recent agent operations, newest first, with catalog names only. */
export async function managerActivity(directory: string) {
  try {
    return { ok: true as const, data: { entries: await readHistory(directory) } };
  } catch {
    return { ok: false as const, error: managerError("HistoryUnavailable") };
  }
}

async function effectResult<A, E extends { readonly code: string }>(effect: Effect.Effect<A, E>) {
  const result = await Effect.runPromise(effect.pipe(Effect.result));
  return Result.isSuccess(result)
    ? { ok: true as const, data: result.success }
    : { ok: false as const, error: managerError(result.failure.code) };
}
// Failures that say nothing about the connection itself are not remembered as a failed test.
const transient = new Set([
  "OperationCancelled",
  "ConnectionChanged",
  "ConnectionNotFound",
  "EnvironmentNotFound",
  "ManagementInvalid",
  "QueueFull",
  "WorkerRestarting",
  "WorkerStopped",
  "DaemonStopping",
]);

/** Read-only data browsing through the same provider operations and bounds as the CLI. */
export async function managerBrowse(
  directory: string,
  input: BrowseRequest,
  signal: AbortSignal,
  dependencies: ManagerDependencies
) {
  const execute = dependencies.read ?? dependencies.execute ?? executeWithDaemon;
  if (input.action === "databases") {
    // Queries name only known databases, so listing them refreshes what the catalog knows.
    const result = await management.inspectConnection(directory, input, true, signal, execute);
    return result.ok
      ? { ok: true as const, data: result.data }
      : { ok: false as const, error: browseError(result.error.code) };
  }
  return browseResult(input, await execute(directory, browseOperation(input), signal));
}

/** Thin HTTP adapter over the same application operations used by the terminal. */
export async function managerOperation(
  directory: string,
  input: ManagerOperation,
  signal: AbortSignal,
  dependencies: ManagerDependencies,
  memory: ManagerMemory = createManagerMemory()
) {
  const secrets = dependencies.secrets ?? credentialStore();
  const execute = dependencies.execute ?? executeWithDaemon;
  const rememberHost = async (env: string, connection: string, uri: string) => {
    const reference = await currentRef(directory, env, connection);
    if (reference) memory.hosts.set(reference, connectionHost(uri) ?? null);
  };
  switch (input.action) {
    case "registerConnection": {
      const result = await effectResult(
        registerConnection(directory, input, secrets, input.revision)
      );
      if (result.ok) await rememberHost(input.env, input.connection, input.uri);
      return result;
    }
    case "renameConnection":
      return management.renameConnection(directory, input, input.revision);
    case "renameEnvironment":
      return management.renameEnvironment(directory, input, input.revision);
    case "removeConnection":
      return management.removeConnection(directory, input, secrets, input.revision);
    case "removeEnvironment":
      return management.removeEnvironment(directory, input.env, secrets, input.revision);
    case "replaceCredential": {
      const result = await management.replaceConnectionCredential(directory, input, {
        secrets,
        signal,
        expectedRevision: input.revision,
        inspect: (uri, inspectionSignal, provider) =>
          execute(
            directory,
            { operation: "inspect", uri, provider, testOnly: true },
            inspectionSignal
          ),
      });
      if (result.ok) await rememberHost(input.env, input.connection, input.uri);
      return result;
    }
    case "settings":
      return effectResult(setSettings(directory, input.patch, input.revision));
    case "test": {
      const reference = await currentRef(directory, input.env, input.connection);
      const result = await management.inspectConnection(directory, input, false, signal, execute);
      if (reference && (result.ok || !transient.has(result.error.code)))
        memory.tests.set(
          reference,
          result.ok ? { ok: true } : { ok: false, code: result.error.code }
        );
      return result;
    }
    case "stopServer":
      return { ok: true as const, data: { stopping: true } };
  }
}
