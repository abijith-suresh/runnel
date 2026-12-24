import { ERRORS, RunnelError } from "../../../protocol.ts";
import { failure } from "../errors.ts";
import type { Config } from "../uri.ts";

/** What the database says about a script's statement, under the names that `pg` uses. */
const FIELDS = [
  ...["severity", "detail", "hint", "position", "where", "schema", "table", "column"],
  ...["dataType", "constraint"],
] as const;
/** The driver's own errors stay in here. This is all a script gets. */
class DatabaseError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
/** What an error becomes when the script doesn't catch it. */
const uncaught = new WeakMap<object, RunnelError>();
export const outcome = (error: unknown) => uncaught.get(error as object);

/**
 * The error for a script, without the database's words when they hold a part of the connection
 * string. The user's name counts too, unless the script itself wrote it.
 */
export function scriptError(error: unknown, sql: string, { leaks, user }: Config): Error {
  const known = failure(error, sql, leaks);
  const said = error as Partial<Record<(typeof FIELDS)[number], string>> & Error & { code: string };
  // Without a severity it comes from the driver or the socket.
  if (error instanceof RunnelError || !said.severity) return known;
  const words = [said.message, ...FIELDS.map((name) => said[name])].filter(Boolean).join("\n");
  const name = new RegExp(`(?<!\\w)${user.replace(/\W/g, "\\$&")}(?!\\w)`, "i");
  const told = !leaks(`${words}\n${sql}`) && (!name.test(words) || name.test(sql));
  const shown = new DatabaseError(said.code, told ? said.message : ERRORS[known.code]);
  if (told)
    for (const field of FIELDS)
      if (said[field] !== undefined) Object.assign(shown, { [field]: said[field] });
  uncaught.set(shown, known);
  return shown;
}
