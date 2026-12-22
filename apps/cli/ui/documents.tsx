import { For, Show } from "solid-js";
import type { Document } from "../src/protocol.ts";
import { CopyButton } from "./copy";
import { enter } from "./model";

/** A type wrapper such as { "$oid": "…" } around a single value. */
const wrapper = (value: unknown): boolean => {
  if (value === null || typeof value !== "object") return true;
  if (Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0]?.startsWith("$") === true &&
    wrapper((value as Record<string, unknown>)[keys[0]])
  );
};

/**
 * A display token. The kinds colour keys, $-prefixed type keys ({ "$oid": … }), strings,
 * numbers and literals; "plain" is punctuation and whitespace. The tokens joined are the text
 * that is shown and copied.
 */
type Kind = "key" | "type" | "string" | "number" | "literal" | "plain";
type Token = [kind: Kind, text: string];

const scalar = (value: unknown): Token => [
  typeof value === "string" ? "string" : typeof value === "number" ? "number" : "literal",
  JSON.stringify(value),
];
const label = (name: string): Token => [
  name.startsWith("$") ? "type" : "key",
  JSON.stringify(name),
];

const inline = (value: unknown, out: Token[]) => {
  if (value === null || typeof value !== "object") {
    out.push(scalar(value));
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    out.push(["plain", "{ "], label(k), ["plain", ": "]);
    inline(v, out);
    out.push(["plain", " }"]);
  }
};

const safe = (text: string) => {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
};

/**
 * Canonical to relaxed EJSON for display: numbers become plain numbers and dates ISO strings,
 * except where that would lose a value (an Int64 beyond 2^53, a non-finite double, -0).
 */
function relaxed(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(relaxed);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const only = keys.length === 1 ? keys[0] : undefined;
  const text = only ? record[only] : undefined;
  if (typeof text === "string") {
    if (only === "$numberInt") return Number(text);
    if (only === "$numberLong") return safe(text) ?? value;
    if (only === "$numberDouble") {
      const n = Number(text);
      return Number.isFinite(n) && !Object.is(n, -0) ? n : value;
    }
  }
  if (only === "$date" && text !== null && typeof text === "object") {
    const ms = safe(String((text as { $numberLong?: unknown }).$numberLong));
    if (ms !== null && ms >= 0 && ms < 253402300800000)
      return { $date: new Date(ms).toISOString().replace(".000Z", "Z") };
  }
  return Object.fromEntries(keys.map((k) => [k, relaxed(record[k])]));
}

/** Indented EJSON, with type wrappers kept on their value's line. */
function ejson(value: unknown, out: Token[] = [], depth = 0): Token[] {
  if (wrapper(value)) {
    inline(value, out);
    return out;
  }
  const pad = "  ".repeat(depth + 1);
  const end = "  ".repeat(depth);
  const array = Array.isArray(value);
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    out.push(["plain", array ? "[]" : "{}"]);
    return out;
  }
  out.push(["plain", array ? "[\n" : "{\n"]);
  entries.forEach(([k, v], i) => {
    out.push(["plain", i === 0 ? pad : `,\n${pad}`]);
    if (!array) out.push(label(k), ["plain", ": "]);
    ejson(v, out, depth + 1);
  });
  out.push(["plain", `\n${end}${array ? "]" : "}"}`]);
  return out;
}

const tone: Record<Kind, string | undefined> = {
  key: "text-code-key",
  type: "text-code-type",
  string: "text-code-string",
  number: "text-code-number",
  literal: "text-code-number",
  plain: undefined,
};
/** Past this many tokens a document shows as plain text, so a huge page stays light. */
const highlightLimit = 10_000;

/** The tokens as text nodes, coloured by kind; never parsed as markup. */
function Highlighted(props: { tokens: Token[] }) {
  return (
    <Show
      when={props.tokens.length <= highlightLimit}
      fallback={<span class="text-fg">{props.tokens.map((t) => t[1]).join("")}</span>}
    >
      {props.tokens.map(([kind, text]) =>
        kind === "plain" ? text : <span class={tone[kind]}>{text}</span>
      )}
    </Show>
  );
}

export function Documents(props: { documents: readonly Document[] }) {
  return (
    <ol aria-label="Documents" class="flex flex-col">
      <For each={props.documents}>
        {(document, i) => {
          const tokens = ejson(relaxed(document));
          const text = tokens.map((t) => t[1]).join("");
          return (
            <li class={`group relative border-b border-line last:border-b-0 ${enter(i())}`}>
              <pre class="overflow-x-auto py-3 pr-12 pl-4 font-mono text-mono leading-5 text-fg-muted max-md:wrap-anywhere max-md:whitespace-pre-wrap">
                <Highlighted tokens={tokens} />
              </pre>
              <CopyButton
                text={() => text}
                label="Copy document"
                class="absolute top-2 right-2 bg-surface opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
              />
            </li>
          );
        }}
      </For>
    </ol>
  );
}
