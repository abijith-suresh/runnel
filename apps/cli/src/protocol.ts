/**
 * The contract between the Runnel server and its clients, the terminal and the browser. Both call
 * the same operations by name with a JSON input and get a JSON `Reply`. Clients import this module
 * directly, so it has no runtime dependencies.
 */

export type Json =
  null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type Document = { readonly [key: string]: Json };
/** Canonical EJSON keeps every BSON type. Relaxed JSON refuses integers it cannot hold exactly. */
export type Format = "ejson" | "json";

export type ProviderId = "mongodb";
export type ProviderInfo = {
  id: ProviderId;
  /** What people call it. */
  name: string;
  /** Decides which commands go with it. */
  kind: "document" | "sql";
  /** Recognizes its connection strings, and nothing more. The provider checks them. */
  connectionString: RegExp;
  /** Databases that are only used when someone names them. */
  system: readonly string[];
};
/** What the server, the terminal and the browser know about a database type without its provider. */
export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: "mongodb",
    name: "MongoDB",
    kind: "document",
    connectionString: /^mongodb(?:\+srv)?:\/\//,
    system: ["admin", "config", "local"],
  },
];
export const providerInfo = (provider: string) => PROVIDERS.find(({ id }) => id === provider);
/** The type of database a connection string is for. */
export const recognize = (text: string) =>
  PROVIDERS.find(({ connectionString }) => connectionString.test(text));

/** The databases to choose from when nobody named one. */
export function databaseChoices(provider: string, databases: readonly string[]) {
  const { system = [] } = providerInfo(provider) ?? {};
  return databases.filter((name) => !system.includes(name));
}

/** A level may be left out when there is exactly one choice for it. */
export type Target = { env?: string; connection?: string; db?: string };
export type ConnectionName = { env: string; connection: string };
/** Where an operation ran, with every name resolved. */
export type Resolved = { env: string; connection: string; db: string };

export type ListedConnection = {
  name: string;
  provider: string;
  /** The databases last seen on this connection. Null when it was never asked. */
  databases: readonly string[] | null;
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
  /** The server exits after this long without work. Zero keeps it running. */
  idleTimeoutMs: number;
  /** An unused database client closes after this long. Zero keeps it open. */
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
  "connection list": {
    input: Empty;
    data: {
      environments: ReadonlyArray<{ name: string; connections: readonly ListedConnection[] }>;
    };
  };
  /** Everything the browser shows at once. Hosts stay out of `connection list`, which agents read. */
  overview: {
    input: Empty;
    data: {
      version: string;
      settings: Settings;
      environments: ReadonlyArray<{
        name: string;
        connections: ReadonlyArray<ListedConnection & { host: string | null }>;
      }>;
    };
  };
  /** Connects first and saves nothing when that fails. `offline` saves without connecting. */
  "connection add": {
    input: ConnectionName & { uri: string; offline?: boolean };
    data: ConnectionName & Pick<ListedConnection, "provider" | "databases">;
  };
  /** Checks the new connection string, then replaces the stored one. */
  "connection replace": { input: ConnectionName & { uri: string }; data: ConnectionName };
  "connection rename": { input: ConnectionName & { name: string }; data: ConnectionName };
  "connection remove": { input: ConnectionName; data: ConnectionName };
  "environment rename": { input: { env: string; name: string }; data: { env: string } };
  "environment remove": { input: { env: string }; data: { env: string } };
  "config list": { input: Empty; data: Settings };
  /** Applies at once. */
  "config set": { input: Partial<Settings>; data: Settings };
  /** Newest first. Records names only, and never what the browser did. */
  history: { input: Empty; data: { entries: readonly HistoryEntry[] } };

  /** Asks the connection and updates its stored list. */
  databases: { input: Omit<Target, "db">; data: ConnectionName & Databases };
  collections: { input: Target; data: Resolved & Collections };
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
  /** Creates a private link that pairs one browser, once. */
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
  InputUnavailable: "Can't read the input file or stream.",
  TerminalRequired: "Connection strings are typed at a hidden prompt, which needs a terminal.",
  PromptCancelled: "Cancelled. Nothing was changed.",
  OutputExists: "The export file already exists. Choose a new name.",
  OutputUnavailable: "Can't save the export. Check the folder and its permissions.",

  EnvironmentRequired: "Choose an environment with -e or --env.",
  EnvironmentNotFound: "There is no environment with that name.",
  ConnectionRequired: "Choose a connection with -c or --connection.",
  ConnectionNotFound: "There is no connection with that name in this environment.",
  ConnectionChanged: "The connection was replaced or removed meanwhile. Try again.",
  DatabaseRequired: "Choose a database with -d or --db.",
  DatabaseNotFound: "There is no database with that name on this connection.",
  CollectionNotFound: "The collection does not exist.",
  NameTaken: "That name is already in use.",

  CatalogInvalid: "Runnel's catalog.json is damaged or was written by another version of Runnel.",
  CatalogUnavailable: "Can't read or save Runnel's catalog.json. Check its path and permissions.",

  ConnectionInvalid: "That isn't a valid connection string.",
  CredentialNotFound:
    "The saved connection string is missing. Replace it in the UI or with runnel connection replace.",
  CredentialTooLarge:
    "The operating system's credential storage can't hold a connection string this long.",
  CredentialStoreUnavailable:
    "The operating system's credential storage is unavailable or locked. Unlock it and try again.",
  CredentialLeftBehind:
    "Done, but the old connection string is still in the operating system's credential storage.",

  ProviderUnsupported: "This version of Runnel does not support the connection's provider.",
  OperationUnsupported: "The connection's provider does not support this operation.",
  AuthenticationFailed: "The database rejected the username or password.",
  PermissionDenied: "The database user does not have permission for this operation.",
  DatabaseUnavailable: "Can't reach the database.",
  DatabaseTimedOut: "The database did not answer in time. A write may already have happened.",
  DatabaseFailed: "The database could not complete the operation.",
  QueryInvalid: "The database rejected the query or pipeline. Check its operators and values.",
  ResultTooLarge: "The result is larger than 512 KiB. Return less data.",
  ResultInvalid: "The result can't be encoded as JSON or EJSON.",
  ResultInexact: "Use --format ejson to keep this 64-bit integer exact.",

  ScriptUnavailable: "Can't read the script. Use a regular .mjs or .js file.",
  ScriptInvalid: "Can't load the script or its imports. Default-export a function.",
  ScriptFailed: "The script failed. It was not retried, and it may already have written data.",
  ScriptTimedOut:
    "The script ran out of time. It was not retried, and it may already have written data.",
  ScriptEnded: "The script has already ended.",

  Cancelled: "The operation was cancelled. A write may already have happened.",
  OutcomeUnknown:
    "Runnel stopped before the result arrived. It was not retried. Check before repeating a write.",
  Busy: "Another version of Runnel is working. Wait for it, or cancel its work with runnel server stop.",
  ServerUnavailable: "Runnel did not start.",
  ServerStopping: "Runnel is stopping. Try again shortly.",
  Unauthorized: "This session has ended. Run runnel ui to open a new one.",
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
