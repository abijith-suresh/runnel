import type { Connection, FieldDef, Submittable } from "pg";
import type Client from "pg/lib/client.js";
import { type Json, LIMITS, RunnelError } from "../../protocol.ts";
import { unusable } from "../sql/errors.ts";
import {
  isOwnType,
  jsonTypes,
  parameter,
  type Step,
  TYPE_STEPS,
  typeParameters,
} from "./values.ts";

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
  readonly #values: readonly Json[];
  readonly #limit: number;
  readonly #signal: AbortSignal | undefined;
  #seen = 0;
  #bytes = 0;
  /** Since the last row. */
  #waiting = 0;
  #synced = false;
  /** The parameters' types, while Runnel asks what is behind them. */
  #asking: number[] | undefined;
  #steps: Step[] = [];
  #release = () => {};

  constructor(sql: string, values: readonly Json[], limit: number, signal?: AbortSignal) {
    this.#sql = sql;
    this.#values = values;
    this.#limit = limit;
    this.#signal = signal;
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
    const described = ({ dataTypeIDs }: { dataTypeIDs: number[] }) =>
      this.#described(connection, dataTypeIDs);
    connection.once("copyInResponse", copy).once("copyOutResponse", copy);
    connection.on("notice", notice).once("parameterDescription", described);
    stream.on("data", count);
    this.#release = () => {
      connection.off("copyInResponse", copy).off("copyOutResponse", copy);
      connection.off("notice", notice).off("parameterDescription", described);
      stream.off("data", count);
    };
    connection.parse({ name: "", text: this.#sql, types: [] }, true);
    if (!this.#values.some(Array.isArray)) return this.#run(connection, []);
    // The type decides how an array is written. Without a sync, nothing separates the question from
    // the statement, not even PgBouncer.
    connection.describe({ type: "S" }, true);
    connection.flush();
  }
  /**
   * Between two round trips the database has nothing to cancel. Without the rest it undoes what the
   * statement did so far.
   */
  #aborted({ stream }: Connection) {
    if (!this.#signal?.aborted) return false;
    this.#fail(this.#signal.reason);
    stream.destroy();
    return true;
  }
  #described(connection: Connection, types: number[]) {
    if (this.#aborted(connection)) return;
    if (!types.some(isOwnType)) return this.#run(connection, types);
    this.#asking = types;
    connection.parse({ name: "", text: TYPE_STEPS, types: [] }, true);
    const fields = types.map((dataTypeID) => ({
      dataTypeID,
      dataTypeModifier: -1,
      tableID: 0,
      columnID: 0,
    }));
    connection.bind({ values: typeParameters(fields) }, true);
    connection.execute({ rows: 0 as unknown as string }, true);
    connection.flush();
  }
  #run(connection: Connection, types: readonly number[]) {
    connection.bind({ values: this.#values.map((value, i) => parameter(value, types[i])) }, true);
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
    if (this.#asking) {
      this.#steps = JSON.parse(fields[0] ?? "[]");
      return;
    }
    this.#seen++;
    this.#waiting = 0;
    let bytes = 0;
    for (const text of fields) bytes += text === null ? 4 : Buffer.byteLength(text);
    this.cut ||= this.#bytes > KEPT_BYTES || bytes > KEPT_BYTES;
    if (!this.cut) this.rows.push(fields);
    this.#bytes += bytes;
  }
  handlePortalSuspended(connection: Connection) {
    if (this.#synced || this.#aborted(connection)) return;
    if (this.#bytes <= KEPT_BYTES) return this.#fetch(connection);
    this.cut = true;
    this.#sync(connection);
  }
  handleCommandComplete({ text }: { text: string }, connection: Connection) {
    if (!this.#synced && this.#aborted(connection)) return;
    if (this.#asking) {
      const types = jsonTypes(this.#asking, this.#steps);
      this.#asking = undefined;
      connection.parse({ name: "", text: this.#sql, types: [] }, true);
      return this.#run(connection, types);
    }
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
export async function execute(
  client: Client,
  sql: string,
  values: readonly Json[],
  limit: number,
  signal?: AbortSignal
) {
  const statement = client.query(new Statement(sql, values, limit, signal));
  await statement.done;
  return statement;
}
