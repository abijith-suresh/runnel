import type { ConnectionTargetRequest } from "../core/target.js";
import type { WorkerOperation, WorkerResult } from "../worker-protocol.js";

type Operation<K> = Extract<WorkerOperation, { operation: K }>;
export type NativeQuery = Operation<"count" | "find" | "aggregate" | "export">;
export type DatabaseNames = { readonly databases: readonly string[]; readonly truncated: boolean };

export interface RegistrationProvider {
  readonly name: string;
  readonly schemes: readonly string[];
  validateConnection(uri: string): void;
  /** Host names only, for display. Must never include credentials or options. */
  host?(uri: string): string;
}

export interface ProviderConnection {
  readonly key: string;
  credential(): Promise<string>;
}

export interface ProviderDatabase extends ProviderConnection {
  readonly env: string;
  readonly db: string;
}

/** Worker-owned provider. Native handles stay inside the provider. */
export interface Provider extends RegistrationProvider {
  test(connection: ProviderConnection, signal?: AbortSignal): Promise<void>;
  listDatabases(connection: ProviderConnection, signal?: AbortSignal): Promise<DatabaseNames>;
  listCollections(database: ProviderDatabase, signal?: AbortSignal): Promise<WorkerResult>;
  describe(
    database: ProviderDatabase,
    request: Operation<"describe">,
    signal?: AbortSignal
  ): Promise<WorkerResult>;
  query(
    request: NativeQuery,
    database: () => Promise<ProviderDatabase>,
    signal?: AbortSignal
  ): Promise<WorkerResult>;
  runScript(
    database: ProviderDatabase,
    request: Operation<"run">,
    connect: (target: ConnectionTargetRequest) => Promise<ProviderDatabase>
  ): Promise<WorkerResult>;
  mapError(error: unknown): WorkerResult;
  close(): Promise<void>;
}
