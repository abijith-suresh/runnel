import { ERRORS, RunnelError } from "../../protocol.ts";

export type Leaks = (text: string) => boolean;

/** Finds any of these secrets in a text, as written, percent-encoded or in another case. */
export function leaksAny(...secrets: (string | undefined)[]): Leaks {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    const whole = secret.toWellFormed();
    for (const form of [whole, encodeURI(whole), encodeURIComponent(whole)])
      forms.add(form.toLowerCase());
  }
  return (text) => {
    const lower = text.toLowerCase();
    return [...forms].some((form) => lower.includes(form));
  };
}

/** By the time a result turns out to be unusable, its statement may have written something. */
export const unusable = (code: "ResultTooLarge" | "ResultInvalid") =>
  new RunnelError(code, `${ERRORS[code]} A write may already have happened.`);

type Said = {
  message: string;
  detail?: string | undefined;
  hint?: string | undefined;
  /** Where in `sql` it went wrong: characters, not UTF-16 units, from 1. */
  position?: number | undefined;
  sql: string;
};

function place(sql: string, position: number) {
  const characters = [...sql];
  const lines = characters
    .slice(0, position - 1)
    .join("")
    .split("\n");
  const column = [...(lines.at(-1) ?? "")].length + 1;
  const [rest = ""] = characters
    .slice(position - 1, position + 39)
    .join("")
    .split("\n");
  return `line ${lines.length}, column ${column}${rest.trim() && `: ${rest.trim()}`}`;
}

const short = (text: string) => (text.length > 500 ? `${text.slice(0, 500)}…` : text);

/**
 * The database's own words about an agent's SQL, so that the agent can fix it. Falls back to the
 * code's fixed message when they hold any part of the connection string.
 */
export function rejected(
  code: "QueryInvalid" | "ConstraintViolated",
  { message, detail, hint, position, sql }: Said,
  leaks: Leaks
) {
  if (leaks([message, detail, hint, sql].join("\n"))) return new RunnelError(code);
  const where = position ? ` (${place(sql, position)})` : "";
  return new RunnelError(
    code,
    [`${short(message).replace(/\.$/, "")}${where}.`, detail && short(detail), hint && short(hint)]
      .filter(Boolean)
      .join(" ")
  );
}
