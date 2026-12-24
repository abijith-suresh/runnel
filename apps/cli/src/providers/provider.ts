import type {
  Aggregate,
  Collections,
  Databases,
  Description,
  Documents,
  Find,
  Format,
  Json,
  Query,
  Rows,
  RunnelError,
  TableDescription,
  Tables,
} from "../protocol.ts";

/** A database type. The server loads one only when a connection needs it. */
export interface Provider {
  /**
   * Checks the syntax offline and returns the host list, never a user, password or option. The
   * catalog refuses `@`, `/`, `?` and whitespace in it, so that no credential can land there.
   */
  hosts(uri: string): string;
  /** Does no I/O. The first operation connects. */
  open(uri: string): DocumentClient | SqlClient;
}

/**
 * An open client. Native handles stay inside it. Every method rejects only with a `RunnelError`
 * whose message holds no credential and no document. It holds the database's own words only when
 * the database rejected an agent's SQL, and only after `sql/errors.ts` found no part of the
 * connection string in them. `db` can be a name this database type doesn't allow, which is
 * `InputInvalid`.
 */
export interface ProviderClient {
  databases(signal: AbortSignal): Promise<Databases>;
  /**
   * Asks the database to stop what a blocked script is running, while its process still lives.
   * Gives up when `signal` aborts.
   */
  cancelSessions?(ids: readonly string[], signal: AbortSignal): Promise<void>;
  /** Ends what a killed script left running in the database. */
  endSessions?(ids: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

/** What every provider of the kind "document" has, and no other. */
export interface DocumentOperations {
  collections(db: string, signal: AbortSignal): Promise<Collections>;
  describe(
    db: string,
    input: { collection: string; format: Format },
    signal: AbortSignal
  ): Promise<Description>;
  find(db: string, input: Find & { format: Format }, signal: AbortSignal): Promise<Documents>;
  count(
    db: string,
    input: { collection: string; filter?: string },
    signal: AbortSignal
  ): Promise<number>;
  aggregate(
    db: string,
    input: Aggregate & { format: Format },
    signal: AbortSignal
  ): Promise<Documents>;
}

/** What every provider of the kind "sql" has, and no other. */
export interface SqlOperations {
  tables(db: string, signal: AbortSignal): Promise<Tables>;
  /** `table` is written as in SQL. */
  describe(db: string, table: string, signal: AbortSignal): Promise<TableDescription>;
  /** Runs exactly one statement, and refuses more before any of them runs. */
  query(db: string, input: Query, signal: AbortSignal): Promise<Rows>;
}

export type DocumentClient = ProviderClient & DocumentOperations;
export type SqlClient = ProviderClient & SqlOperations;

/** A database type inside a script process. It is loaded there and never in the server. */
export interface ScriptProvider {
  /**
   * Opens a client and returns what gives the script a handle on one of its databases. Nothing
   * reachable from a handle may lead to the connection string. `session` reports what the server
   * has to end when the process is gone, before the database starts work for it. `ended` takes that
   * back. The ID holds no credential.
   */
  open(uri: string, session: (id: string, ended?: boolean) => void): (db: string) => unknown;
  /** Given to a script whose own database is of this type, next to `db`, `connect` and so on. */
  readonly context?: Readonly<Record<string, unknown>>;
  /** Encodes what such a script returned, or rejects what it can't encode exactly. */
  encode(value: unknown, format: Format): Json;
  /** Undefined when the error isn't from this provider's driver. */
  failure(error: unknown): RunnelError | undefined;
}
/** `active` throws once the script has ended or is out of time, and `signal` aborts when it ends. */
export type StartScript = (run: {
  active: () => void;
  deadline: number | null;
  signal: AbortSignal;
}) => ScriptProvider;
