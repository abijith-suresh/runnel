import type {
  Aggregate,
  Collections,
  Databases,
  Description,
  Documents,
  Find,
  Format,
} from "../protocol.ts";

/** A database type. The server loads one only when a connection needs it. */
export interface Provider {
  readonly name: string;
  readonly schemes: readonly string[];
  /** Checks the syntax offline and returns the host list, never a user, password or option. */
  hosts(uri: string): string;
  /** Does no I/O. The first operation connects. */
  open(uri: string): ProviderClient;
  /** The entry point of a script process for this provider, when it supports scripts. */
  readonly script?: URL;
}

/**
 * An open client. Native handles stay inside it. Every method rejects only with a `RunnelError`
 * whose message holds no credential, document or driver text.
 */
export interface ProviderClient {
  databases(signal: AbortSignal): Promise<Databases>;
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
  aggregate?(
    db: string,
    input: Aggregate & { format: Format },
    signal: AbortSignal
  ): Promise<Documents>;
  /** Ends what a killed script left running in the database. */
  endSessions?(ids: readonly string[]): Promise<void>;
  close(): Promise<void>;
}
