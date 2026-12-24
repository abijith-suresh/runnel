import type { FieldDef } from "pg";
import { prepareValue } from "pg/lib/utils.js";
import { parse as parseArray } from "postgres-array";
import type { Json } from "../../protocol.ts";
import { parseExact, parseNumbers } from "../../shared/json.ts";

type Convert<T> = (text: string) => T;
/** Conversions by the type's object ID. Any other type keeps the database's text. */
type Converters<T> = Readonly<Record<number, Convert<T>>>;

// An integer this small is exact, and so is an object ID.
const integer = Number;
const boolean = (text: string) => text === "t";
// NaN and the infinities stay text, because JSON has none.
const float: Convert<Json> = (text) => (/^-?\d/.test(text) ? parseExact(text) : text);
/** For a result that has to be JSON. */
export const exact: Converters<Json> = {
  16: boolean,
  21: integer,
  23: integer,
  26: integer,
  700: float,
  701: float,
  114: parseExact,
  3802: parseExact,
};

/** Also reads the older format, which a script can ask for. */
const bytes = (text: string) =>
  text.startsWith("\\x")
    ? Buffer.from(text.slice(2), "hex")
    : Buffer.from(
        text.replace(/\\(\\|\d{3})/g, (_, code) =>
          code === "\\" ? code : String.fromCharCode(Number.parseInt(code, 8))
        ),
        "latin1"
      );
/** For a script, which can hold more than JSON does. */
export const native: Converters<unknown> = {
  16: boolean,
  17: bytes,
  21: integer,
  23: integer,
  26: integer,
  700: Number,
  701: Number,
  114: parseNumbers,
  3802: parseNumbers,
};
/** The most common types that are text for a script: neither in `native` nor arrays or domains. */
export const TEXT_TYPES = [
  18, 19, 20, 25, 1042, 1043, 1082, 1083, 1114, 1184, 1186, 1266, 1700, 2950,
];

/**
 * One step from a column's type down to the type its text is converted by: a domain leads to its
 * base type and an array to its element.
 */
export type Step = {
  /** Counts from 1. */
  column: number;
  /** As the schema declares it. */
  name: string;
  oid: number;
  kind: "domain" | "array" | "plain";
  delimiter: string;
};
/**
 * The steps for every column, in order. The server only reports a domain's base type, so its name
 * comes from the table. A type such as `point` has elements without being an array.
 */
export const TYPE_STEPS = `
with recursive columns as (
  select f.n, coalesce(a.atttypid, f.type) as declared, coalesce(a.atttypmod, f.mod) as mod,
    f.type as sent
  from unnest($1::oid[], $2::int4[], $3::oid[], $4::int2[])
    with ordinality as f(type, mod, relation, number, n)
  left join pg_catalog.pg_attribute a on a.attrelid = f.relation and a.attnum = f.number
), walk(root, oid, depth) as (
  select distinct sent, sent, 0 from columns
  union all
  select w.root, case when t.typtype = 'd' then t.typbasetype else t.typelem end, w.depth + 1
  from walk w
  join pg_catalog.pg_type t on t.oid = w.oid
  left join pg_catalog.pg_type e on e.oid = t.typelem
  where w.depth < 32 and (t.typtype = 'd' or e.typarray = t.oid)
)
select json_agg(json_build_object(
  'column', c.n, 'name', pg_catalog.format_type(c.declared, c.mod), 'oid', w.oid::int8,
  'delimiter', t.typdelim::text,
  'kind', case when t.typtype = 'd' then 'domain' when e.typarray = t.oid then 'array' else 'plain' end
) order by c.n, w.depth)
from columns c
join walk w on w.root = c.sent
join pg_catalog.pg_type t on t.oid = w.oid
left join pg_catalog.pg_type e on e.oid = t.typelem`;

export const typeParameters = (
  fields: readonly Pick<FieldDef, "dataTypeID" | "dataTypeModifier" | "tableID" | "columnID">[]
) =>
  [
    fields.map((field) => field.dataTypeID),
    fields.map((field) => field.dataTypeModifier),
    fields.map((field) => field.tableID),
    fields.map((field) => field.columnID),
  ].map(prepareValue);

const JSON_TYPES: unknown[] = [114, 3802];
const JSON_ARRAYS: unknown[] = [199, 3807];
/** Postgres numbers its own types below this, and none of those hides JSON behind another name. */
export const isOwnType = (type: number) => type >= 16384;
/** Replaces the types that are JSON, or an array of it, under a name of the user's own. */
export const jsonTypes = (types: readonly number[], steps: readonly Step[]) =>
  types.map((type, index) => {
    const [first, element] = steps
      .filter(({ column, kind }) => column === index + 1 && kind !== "domain")
      .map(({ oid }) => oid);
    return JSON_TYPES.includes(element) ? 3807 : (first ?? type);
  });

/**
 * An array for a parameter that takes JSON: one JSON value for a JSON type, and an array with one
 * JSON value for each item for an array of JSON. Null is always SQL's.
 */
export function jsonParameter(
  value: readonly unknown[],
  type: number | undefined,
  json: (value: unknown) => string
) {
  if (JSON_TYPES.includes(type)) return json(value);
  if (JSON_ARRAYS.includes(type))
    return prepareValue(value.map((item) => (item === null ? null : json(item))));
}
/** What to send for a parameter. */
export const parameter = (value: Json, type: number | undefined) =>
  (Array.isArray(value) ? jsonParameter(value, type, JSON.stringify) : undefined) ??
  prepareValue(value);

function converter<T>([step, ...rest]: readonly Step[], known: Converters<T>): Convert<unknown> {
  if (step?.kind === "domain") return converter(rest, known);
  // Only `box` separates its elements with something else, and the parser doesn't know it.
  if (step?.kind === "array" && rest.at(-1)?.delimiter === ",") {
    const element = converter(rest, known);
    return (text) => parseArray(text, element);
  }
  return (step && known[step.oid]) ?? ((text) => text);
}

/** A name, a type and a conversion for each column. `T` also has to cover strings and arrays. */
export function columns<T>(
  fields: readonly Pick<FieldDef, "name">[],
  steps: readonly Step[],
  known: Converters<T>
) {
  return fields.map(({ name }, index) => {
    const own = steps.filter(({ column }) => column === index + 1);
    return { name, type: own[0]?.name ?? "unknown", convert: converter(own, known) as Convert<T> };
  });
}
