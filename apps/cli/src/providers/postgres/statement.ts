import type { Connection, FieldDef, Submittable } from "pg";
import type Client from "pg/lib/client.js";
import { LIMITS, RunnelError } from "../../protocol.ts";
import { unusable } from "../sql/errors.ts";

/** Rows to ask for at a time. One more than the default limit needs a single round trip. */
const BATCH = LIMITS.defaultDocuments + 1;
/**
 * Enough to fill a result, whatever the text shrinks to once it is converted. No row above it is
 * converted either, because a large one takes seconds in which the server does nothing else.
 */
const KEPT_BYTES = 2 * LIMITS.resultBytes;
/** As large as a MongoDB document gets. The driver holds a whole row before it hands it over. */
const ROW_BYTES = 16 * 1024 * 1024;

export type Row = readonly (string | null)[];
type Values = (string | null)[];
/** The tag of a statement that changes rows. Others count the rows they read. */
const CHANGED = /^(?:INSERT \d+|UPDATE|DELETE|MERGE) (\d+)$/;

/**
 * One statement for `client.query`, whose own promise and `pg-cursor` both lose something: this one
 * always settles, reports an error raised at commit, and refuses COPY. It always uses the extended
 * protocol, so the database refuses a second statement before the first one runs. Rows past `limit`
 * are never fetched, though the database may already have done a statement's writes for all of them.
 */
class Statement implements Submittable {
  fields: FieldDef[] = [];
  readonly rows: Row[] = [];
  affected: number | undefined;
  /** Rows were left out, because one is too large or the ones before it already fill a result. */
  cut = false;
  readonly #settled = Promise.withResolvers<void>();
  readonly done = this.#settled.promise;
  readonly #sql: string;
  readonly #values: Values;
  readonly #limit: number;
  #seen = 0;
  #bytes = 0;
  /** Since the last row. */
  #waiting = 0;
  #synced = false;
  #release = () => {};

  constructor(sql: string, values: Values, limit: number) {
    this.#sql = sql;
    this.#values = values;
    this.#limit = limit;
    this.done.catch(() => {});
  }

  submit(connection: Connection) {
    const { stream } = connection;
    const refuse = (error: RunnelError) => {
      this.#fail(error);
      stream.destroy();
    };
    // Nothing reads or feeds a COPY here, and only the end of the connection stops one.
    const copy = () =>
      refuse(new RunnelError("QueryInvalid", "COPY to or from stdin can't run here."));
    const count = (chunk: Buffer) => {
      this.#waiting += chunk.length;
      if (this.#waiting > ROW_BYTES) refuse(unusable("ResultTooLarge"));
    };
    const notice = () => {
      this.#waiting = 0;
    };
    connection.once("copyInResponse", copy).once("copyOutResponse", copy);
    connection.on("notice", notice);
    stream.on("data", count);
    this.#release = () => {
      connection.off("copyInResponse", copy).off("copyOutResponse", copy);
      connection.off("notice", notice);
      stream.off("data", count);
    };
    connection.parse({ name: "", text: this.#sql, types: [] }, true);
    connection.bind({ values: this.#values }, true);
    connection.describe({ type: "P" }, true);
    this.#fetch(connection);
  }
  #fetch(connection: Connection) {
    const rows = Math.min(BATCH, this.#limit + 1 - this.#seen);
    // The driver writes a number here, whatever its types say.
    connection.execute({ rows: rows as unknown as string }, true);
    // Commits, which also closes the portal. No later batch needs it when this one is enough.
    if (this.#seen + rows > this.#limit) this.#sync(connection);
    else connection.flush();
  }
  #sync(connection: Connection) {
    if (!this.#synced) connection.sync();
    this.#synced = true;
  }
  #fail(error: unknown) {
    this.#release();
    this.#settled.reject(error);
  }

  handleRowDescription({ fields }: { fields: FieldDef[] }) {
    this.fields = fields;
  }
  handleDataRow({ fields }: { fields: Row }) {
    this.#seen++;
    this.#waiting = 0;
    let bytes = 0;
    for (const text of fields) bytes += text === null ? 4 : Buffer.byteLength(text);
    this.cut ||= this.#bytes > KEPT_BYTES || bytes > KEPT_BYTES;
    if (!this.cut) this.rows.push(fields);
    this.#bytes += bytes;
  }
  handlePortalSuspended(connection: Connection) {
    if (this.#synced) return;
    if (this.#bytes <= KEPT_BYTES) return this.#fetch(connection);
    this.cut = true;
    this.#sync(connection);
  }
  handleCommandComplete({ text }: { text: string }, connection: Connection) {
    const count = CHANGED.exec(text)?.[1];
    if (count !== undefined) this.affected = Number(count);
    this.#sync(connection);
  }
  handleEmptyQuery(connection: Connection) {
    this.#sync(connection);
  }
  handleReadyForQuery() {
    this.#release();
    this.#settled.resolve();
  }
  /** Also for a lost connection, and for an error that only shows at commit. */
  handleError(error: unknown, connection: Connection) {
    this.#sync(connection);
    this.#fail(error);
  }
  // `copy` has already ended the connection.
  handleCopyInResponse() {}
  handleCopyData() {}
}

/** Runs one statement and returns up to one row more than `limit`, all as the database's text. */
export async function execute(client: Client, sql: string, values: Values, limit: number) {
  const statement = client.query(new Statement(sql, values, limit));
  await statement.done;
  return statement;
}
