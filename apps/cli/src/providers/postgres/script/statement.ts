import type Client from "pg/lib/client.js";
import type Connection from "pg/lib/connection.js";
import Query, { type Result } from "pg/lib/query.js";
import { RunnelError } from "../../../protocol.ts";
import {
  columns,
  isOwnType,
  jsonTypes,
  native,
  type Step,
  TEXT_TYPES,
  TYPE_STEPS,
  typeParameters,
} from "../values.ts";
import { parameter } from "./parameters.ts";

export type Input = { text: string; values: unknown[]; rowMode?: "array" | undefined };
type Convert = (text: string) => unknown;
/** How to read each type, by object ID. */
type Types = Map<number, Convert>;
/** What the statements of one database have in common. */
export type Context = {
  mark: string;
  types: Types;
  /** What `jsonTypes` says about a parameter's type. */
  json: Map<number, number>;
};

const asText: Convert = (text) => text;

/**
 * Reads the arguments of `query` as `pg` does. The driver never gets the script's own objects. An
 * array stays one until `prepared` knows its type.
 */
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
  return {
    text,
    values: list.map((value) => (Array.isArray(value) ? value : parameter(value))),
    rowMode,
  };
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

/** Asks for the types of a statement's parameters and runs nothing. */
class Question extends Statement {
  override prepare(connection: Connection) {
    connection.parse({ name: "", text: this.text, types: [] }, true);
    connection.describe({ type: "S" }, true);
    connection.sync();
  }
}

/**
 * Puts the mark in front, since Postgres only keeps the start of a long statement. A hint for the
 * planner stays before it, because pg_hint_plan only reads the first comment.
 */
const marked = (sql: string, mark: string) =>
  sql.replace(/^(?:\s*\/\*\+[\s\S]*?\*\/)?/, (hint) => hint + mark);

/** Runs what `pg` would run, and settles when the client is ready for the next one. */
export function send(
  client: Client,
  input: Input,
  context: Context,
  Kind = Statement
): Promise<Result[]> {
  const { connection } = client;
  const { mark, types } = context;
  return new Promise((resolve, reject) => {
    const refused = () =>
      new RunnelError("QueryInvalid", "COPY to or from stdin can't run in a script.");
    const statement: Statement = new Kind({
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

/** The steps to what is behind these types. */
async function steps(client: Client, types: readonly number[], context: Context): Promise<Step[]> {
  const fields = types.map((dataTypeID) => ({
    dataTypeID,
    dataTypeModifier: -1,
    tableID: 0,
    columnID: 0,
  }));
  const question = { text: TYPE_STEPS, values: typeParameters(fields), rowMode: "array" as const };
  const [answer] = await send(client, question, context);
  return (answer?.rows[0]?.[0] ?? []) as Step[];
}

/** Writes arrays as their parameters need it, which takes a question that other values don't. */
export async function prepared(client: Client, input: Input, context: Context): Promise<Input> {
  const { text, values } = input;
  if (!values.some(Array.isArray)) return input;
  let types: number[] = [];
  const described = ({ dataTypeIDs }: { dataTypeIDs: number[] }) => {
    types = dataTypeIDs;
  };
  client.connection.on("parameterDescription", described);
  try {
    await send(client, { text, values: [null] }, context, Question);
  } finally {
    client.connection.off("parameterDescription", described);
  }
  const { json } = context;
  const unknown = [...new Set(types)].filter((type) => isOwnType(type) && !json.has(type));
  if (unknown.length)
    for (const [index, type] of jsonTypes(unknown, await steps(client, unknown, context)).entries())
      json.set(unknown[index] as number, type);
  return {
    ...input,
    values: values.map((value, index) => {
      const type = types[index] ?? 0;
      return Array.isArray(value) ? parameter(value, json.get(type) ?? type) : value;
    }),
  };
}

/** Learns the types in these results that nobody asked about yet, and converts their values. */
export async function convert(client: Client, results: readonly Result[], context: Context) {
  const { types } = context;
  const all = results.flatMap(({ fields }) => fields).map(({ dataTypeID }) => dataTypeID);
  const unknown = [...new Set(all)].filter((type) => !types.has(type));
  if (!unknown.length) return;
  const found = await steps(client, unknown, context);
  for (const [index, { convert }] of columns(
    unknown.map(() => ({ name: "" })),
    found,
    native
  ).entries())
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
