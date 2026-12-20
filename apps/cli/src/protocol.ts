/**
 * The contract between the Runnel server and its clients, the terminal and the browser. Both call
 * the same operations by name with a JSON input and get a JSON `Reply`. Clients import this module
 * directly, so it has no runtime dependencies.
 */

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };
export type Document = { readonly [key: string]: Json };
/** Canonical EJSON keeps every BSON type. Relaxed JSON refuses integers it cannot hold exactly. */
export type Format = "ejson" | "json";

/** A level may be left out when there is exactly one choice for it. */
export type Target = { env?: string; connection?: string; db?: string };
export type ConnectionName = { env: string; connection: string };
/** Where an operation ran, with every name resolved. */
export type Resolved = { env: string; connection: string; db: string };

export type ListedConnection = {
  name: string;
  provider: string;
  knownDatabases: readonly string[];
  /** When the server last reached this connection. Null means never. */
  refreshedAt: string | null;
};

/** Filters, projections, sorts and pipelines are JSON or EJSON text, parsed by the provider. */
export type Find = {
  collection: string;
  filter?: string;
  projection?: string;
  sort?: string;
  limit?: number;
  skip?: number;
  format?: Format;
};
export type Aggregate = { collection: string; pipeline: string; limit?: number; format?: Format };

export type Databases = { databases: readonly string[]; truncated: boolean };
export type Collections = {
  collections: ReadonlyArray<{ name: string; type: string }>;
  truncated: boolean;
};
/** The limit that cut the result short, or false when it is complete. */
export type Truncated = false | "documents" | "bytes";
export type Documents = { documents: readonly Document[]; truncated: Truncated };
export type Description = {
  metadata: Document;
  indexes: readonly Document[];
  truncated: Truncated;
};

export type Settings = {
  /** The server exits after this long without work. Zero keeps it running. Read at its start. */
  idleTimeoutMs: number;
  /** An unused database client closes after this long. Zero keeps it open. Read at server start. */
  poolIdleTimeoutMs: number;
  /** The default script deadline. Zero means none. */
  scriptTimeoutMs: number;
  historyEnabled: boolean;
  historyLimit: number;
  theme: "system" | "dark" | "light";
};

export type HistoryEntry = {
  timestamp: string;
  durationMs: number;
  operation: OperationName;
  env?: string;
  connection?: string;
  /** Absent when the operation succeeded. */
  error?: ErrorCode;
};

/** Every operation's input and result. An operation is named after its terminal command. */
export type Operations = {
  ls: {
    /** `refresh` reaches every connection first and updates its known databases. */
    input: { refresh?: boolean };
    data: {
      environments: ReadonlyArray<{
        name: string;
        connections: ReadonlyArray<ListedConnection & { refreshError?: Failure }>;
      }>;
    };
  };
  /** Everything the browser shows at once. Hosts stay out of `ls`, which agents read. */
  overview: {
    input: Empty;
    data: {
      settings: Settings;
      environments: ReadonlyArray<{
        name: string;
        connections: ReadonlyArray<ListedConnection & { host: string | null }>;
      }>;
    };
  };
  /** Saves without connecting. */
  add: { input: ConnectionName & { uri: string }; data: ConnectionName & { provider: string } };
  /** Checks the new credential, then replaces the stored one. */
  "connection rotate": { input: ConnectionName & { uri: string }; data: ConnectionName };
  "connection rename": { input: ConnectionName & { name: string }; data: ConnectionName };
  "connection remove": { input: ConnectionName; data: ConnectionName };
  /** Connects, then saves the databases it can see as the known databases. */
  "connection test": { input: ConnectionName; data: Databases };
  "environment rename": { input: { env: string; name: string }; data: { env: string } };
  "environment remove": { input: { env: string }; data: { env: string } };
  "settings get": { input: Empty; data: Settings };
  "settings set": { input: Partial<Settings>; data: Settings };
  /** Newest first. Records names only, and never what the browser did. */
  history: { input: Empty; data: { entries: readonly HistoryEntry[] } };

  list: { input: Target; data: Resolved & Collections };
  describe: {
    input: Target & { collection: string; format?: Format };
    data: Resolved & { collection: string; format: Format } & Description;
  };
  find: {
    input: Target & Find;
    data: Resolved & { collection: string; format: Format } & Documents;
  };
  count: {
    input: Target & { collection: string; filter?: string };
    data: Resolved & { collection: string; count: number };
  };
  aggregate: {
    input: Target & Aggregate;
    data: Resolved & { collection: string; format: Format } & Documents;
  };
  run: {
    /**
     * `path` and `cwd`, the caller's directory, are absolute. `timeoutMs` defaults to the
     * `scriptTimeoutMs` setting.
     */
    input: Target & { path: string; cwd: string; args?: Json; format?: Format; timeoutMs?: number };
    data: Resolved & { format: Format; value: Json };
  };

  "server status": {
    input: Empty;
    data: { running: true; pid: number; version: string; rssBytes: number; active: number };
  };
  /** Replies once active work has ended. `whenIdle` refuses with Busy instead of cancelling work. */
  "server stop": { input: { whenIdle?: boolean }; data: { stopped: true } };
  /** Creates a single-use link that pairs one browser. */
  ui: { input: Empty; data: { url: string } };
};
type Empty = Record<string, never>;
export type OperationName = keyof Operations;
export type Input<Name extends OperationName> = Operations[Name]["input"];
export type Data<Name extends OperationName> = Operations[Name]["data"];

/** One newline-terminated JSON request per terminal connection, answered by one `Reply` line. */
export type Request = { token: string; operation: OperationName; input: unknown };

/** A warning means the operation succeeded but left something behind. */
export type Reply<T> = { ok: true; data: T; warning?: Failure } | { ok: false; error: Failure };
export type Failure = { code: ErrorCode; message: string };

/** The private record a running server publishes for terminal clients. */
export type ServerRecord = {
  endpoint: string;
  token: string;
  instance: string;
  pid: number;
  /** Differs from the client's own build after an upgrade, so the client replaces the server. */
  build: string;
};

export const LIMITS = {
  /** One request or reply on the terminal connection. */
  messageBytes: 1024 * 1024,
  uriBytes: 16 * 1024,
  documents: 1000,
  defaultDocuments: 100,
  resultBytes: 512 * 1024,
  names: 1000,
  skip: 2 ** 31 - 1,
  /** Just under Node's largest timer. */
  scriptTimeoutMs: 2 ** 31 - 101,
  /** The inclusive range of each numeric setting. */
  settings: {
    idleTimeoutMs: [0, 2 ** 31 - 1],
    poolIdleTimeoutMs: [0, 2 ** 31 - 1],
    scriptTimeoutMs: [0, 2 ** 31 - 101],
    historyLimit: [10, 1000],
  },
} as const;

/** The stable error codes, each with its default message. Messages never contain a credential. */
export const ERRORS = {
  InputInvalid: "The input is invalid. Check its names, values and JSON.",
  InputTooLarge: "The input is too large.",
  InputUnavailable: "Cannot read the input file or stream.",
  TerminalRequired: "Connection strings are typed at a hidden prompt, which needs a terminal.",
  PromptCancelled: "Cancelled. Nothing was changed.",
  OutputExists: "The export destination already exists. Choose a new filename.",
  OutputUnavailable: "Cannot save the export. Check the destination directory and its permissions.",

  EnvironmentRequired: "Specify an environment with -e or --env.",
  EnvironmentNotFound: "The environment is not configured.",
  ConnectionRequired: "Specify a connection with -c or --connection.",
  ConnectionNotFound: "The connection is not configured.",
  ConnectionChanged: "The connection was replaced or removed meanwhile. Try again.",
  DatabaseRequired: "Specify a database with -d or --db.",
  DatabaseNotFound: "The database is not known for this connection.",
  CollectionNotFound: "The collection does not exist.",
  NameTaken: "That name is already in use.",

  CatalogInvalid: "The catalog is damaged or was written by another version of Runnel.",
  CatalogUnavailable: "Cannot read or save the catalog. Check its path and permissions.",

  ConnectionInvalid: "Enter a valid connection string.",
  CredentialNotFound:
    "The stored credential is missing. Replace it in the UI or with runnel connection rotate.",
  CredentialTooLarge: "The operating system's credential storage cannot hold a string this long.",
  CredentialStoreUnavailable:
    "The operating system's credential storage is unavailable or locked. Unlock it and retry.",
  CredentialLeftBehind:
    "Saved, but the old credential could not be removed from the operating system's storage.",

  ProviderUnsupported: "This version of Runnel does not support the connection's provider.",
  OperationUnsupported: "The connection's provider does not support this operation.",
  AuthenticationFailed: "The database rejected the stored credential.",
  PermissionDenied: "The database user does not have permission for this operation.",
  DatabaseUnavailable: "Cannot reach the database server.",
  DatabaseTimedOut: "The database did not answer in time. A write may already have happened.",
  DatabaseFailed: "The database could not complete the operation.",
  QueryInvalid: "The database rejected the query or pipeline. Check its operators and values.",
  ResultTooLarge: "The result is larger than 512 KiB. Return less data.",
  ResultInvalid: "The result cannot be encoded as JSON or EJSON.",
  ResultInexact: "Use --format ejson to keep this 64-bit integer exact.",

  ScriptUnavailable: "Cannot read the script. Use a regular .mjs or .js file.",
  ScriptInvalid: "Cannot load the script or its imports. Default-export a function.",
  ScriptFailed: "The script failed. It was not retried, and it may already have written data.",
  ScriptTimedOut:
    "The script passed its deadline. It was not retried, and it may already have written data.",
  ScriptEnded: "The script has already ended.",

  Cancelled: "The operation was cancelled. A write may already have happened.",
  OutcomeUnknown:
    "The server connection closed before the result arrived. It was not retried. Check before repeating a write.",
  Busy: "Another version of Runnel is working. Wait for it, or cancel its work with runnel server stop.",
  ServerUnavailable: "The Runnel server did not start.",
  ServerStopping: "The Runnel server is stopping. Retry shortly.",
  Unauthorized: "This session has ended. Run runnel ui for a new link.",
  Forbidden: "This request is not allowed.",
  InternalError: "Runnel could not complete the operation.",
} as const;
export type ErrorCode = keyof typeof ERRORS;

/** The one error that crosses module and process boundaries. Its message is safe to show. */
export class RunnelError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string = ERRORS[code]) {
    super(message);
    this.code = code;
  }
}
