import type Client from "pg/lib/client.js";
import type Connection from "pg/lib/connection.js";
import Query, { type Result } from "pg/lib/query.js";
import { prepareValue } from "pg/lib/utils.js";
import { RunnelError } from "../../../protocol.ts";
import { columns, native, type Step, TEXT_TYPES, TYPE_STEPS, typeParameters } from "../values.ts";

export type Input = { text: string; values: unknown[]; rowMode?: "array" | undefined };
type Convert = (text: string) => unknown;
/** How to read each type, by object ID. */
type Types = Map<number, Convert>;
/** What the statements of one database have in common. */
export type Context = { mark: string; types: Types };

const asText: Convert = (text) => text;

/** A value from MongoDB would arrive as JSON, so that an ID would keep its quotes. */
function parameter(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(parameter);
  const { _bsontype: type, sub_type: kind } = (value ?? {}) as Record<string, unknown>;
  if (type === "Binary" && kind !== 4) return (value as { value(): Uint8Array }).value();
  return /^(ObjectId|Long|Decimal128|Double|Int32|Timestamp|Binary)$/.test(String(type))
    ? String(value)
    : value;
}

/** Reads the arguments of `query` as `pg` does. The driver never gets the script's own objects. */
export function readInput(input: unknown, given: unknown): Input {
  const { text, values, rowMode, types, submit } = (
    typeof input === "string" ? { text: input } : (input ?? {})
  ) as Record<string, unknown>;
  const list = given ?? values ?? [];
  if (
    typeof text !== "string" ||
    !Array.isArray(list) ||
    (rowMode !== undefined && rowMode !== "array") ||
    types ||
    submit
  )
    throw new RunnelError(
      "InputInvalid",
      "query takes SQL and an array of values, or an object with text, values and rowMode."
    );
  return { text, values: list.map((value) => prepareValue(parameter(value))), rowMode };
}

/** Nothing reads or feeds a COPY here. */
class Statement extends Query {
  copies = false;
  override handleCopyInResponse(connection: Connection) {
    this.copies = true;
    super.handleCopyInResponse(connection);
  }
  override handleCopyData() {
    this.copies = true;
  }
}

/**
 * Puts the mark in front, since Postgres only keeps the start of a long statement. A hint for the
 * planner stays before it, because pg_hint_plan only reads the first comment.
 */
const marked = (sql: string, mark: string) =>
  sql.replace(/^(?:\s*\/\*\+[\s\S]*?\*\/)?/, (hint) => hint + mark);

/** Runs what `pg` would run, and settles when the client is ready for the next one. */
export function send(client: Client, input: Input, context: Context): Promise<Result[]> {
  const { connection } = client;
  const { mark, types } = context;
  return new Promise((resolve, reject) => {
    const refused = () =>
      new RunnelError("QueryInvalid", "COPY to or from stdin can't run in a script.");
    const statement: Statement = new Statement({
      ...input,
      text: marked(input.text, mark),
      types: { getTypeParser: (type) => types.get(type) ?? asText },
      callback(error, results) {
        if (!error) return statement.copies ? reject(refused()) : resolve([results].flat());
        // Only the server's own errors come before it is ready. It hangs up after some of them.
        if (!("severity" in error)) return reject(error);
        // As in the script's own SQL.
        if ("position" in error && error.position)
          error.position = String(Number(error.position) - mark.length);
        const settle = () => {
          connection.off("readyForQuery", settle).off("end", settle);
          reject(statement.copies ? refused() : error);
        };
        connection.on("readyForQuery", settle).on("end", settle);
      },
    });
    client.query(statement);
  });
}

/** Its own failure to read a value isn't the driver's or the database's. */
const careful =
  (convert: Convert): Convert =>
  (text) => {
    try {
      return convert(text);
    } catch {
      throw new RunnelError("ResultInvalid");
    }
  };

export const knownTypes = (): Types =>
  new Map([
    ...TEXT_TYPES.map((type) => [type, asText] as const),
    ...Object.entries(native).map(([type, convert]) => [Number(type), careful(convert)] as const),
  ]);

/** Learns the types in these results that nobody asked about yet, and converts their values. */
export async function convert(client: Client, results: readonly Result[], context: Context) {
  const { types } = context;
  const found = results.flatMap(({ fields }) => fields).map(({ dataTypeID }) => dataTypeID);
  const unknown = [...new Set(found)].filter((type) => !types.has(type));
  if (!unknown.length) return;
  const fields = unknown.map((dataTypeID) => ({
    name: "",
    dataTypeID,
    dataTypeModifier: -1,
    tableID: 0,
    columnID: 0,
  }));
  const question = { text: TYPE_STEPS, values: typeParameters(fields), rowMode: "array" as const };
  const [answer] = await send(client, question, context);
  const steps = (answer?.rows[0]?.[0] ?? []) as Step[];
  for (const [index, { convert }] of columns(fields, steps, native).entries())
    types.set(unknown[index] as number, careful(convert));
  for (const { fields, rows } of results) {
    const array = Array.isArray(rows[0]);
    // The last of several columns with one name is the one in the row.
    const late = new Map(
      fields.map(({ name, dataTypeID }, index) => [
        array ? index : name,
        unknown.includes(dataTypeID) ? types.get(dataTypeID) : undefined,
      ])
    );
    for (const [key, convert] of late)
      if (convert)
        for (const row of rows) if (row[key] !== null) row[key] = convert(row[key] as string);
  }
}
