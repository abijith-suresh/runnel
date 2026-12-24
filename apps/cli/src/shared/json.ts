import type { Json } from "../protocol.ts";

// TypeScript doesn't declare this part of ES2026 yet.
const { parse, rawJSON, isRawJSON } = JSON as unknown as {
  parse: (
    text: string,
    reviver: (key: string, value: unknown, context: { source?: string }) => unknown
  ) => Json;
  rawJSON: (text: string) => Json;
  isRawJSON: (value: unknown) => boolean;
};

const parseUnless = (text: string, keeps: (value: number, source: string) => boolean) =>
  parse(text, (_key, value, { source }) =>
    typeof value === "number" && source !== undefined && !keeps(value, source)
      ? rawJSON(source)
      : value
  );

/**
 * `JSON.parse` that keeps every digit. A number JavaScript would round or rewrite, such as
 * 9007199254740993 or 1.50, becomes an object that `JSON.stringify` writes as it was. Only one
 * `JSON.stringify` does, so whoever parses the text again needs this too.
 */
export const parseExact = (text: string): Json =>
  parseUnless(text, (value, source) => String(value) === source);

/**
 * `parseExact` for a script's result as `JSON.stringify` wrote it. That is much slower than
 * `JSON.parse`, so only a text that seems to have such a number pays for it.
 */
export const parseResult = (text: string): Json =>
  /(?:^|[[:,])(?:-?(?:[\d.]{16}|[\d.]+e)|-0(?:[\],}]|$))/i.test(text)
    ? parseExact(text)
    : JSON.parse(text);

/** The digits without zeros around them, and where they stand. Equal for 1.50 and 15e-1. */
function digits(number: string) {
  const [, sign, whole = "", fraction = "", exponent = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(number) ?? [];
  const all = (whole + fraction).replace(/^0+/, "");
  const kept = all.replace(/0+$/, "");
  return kept && `${sign}${kept}e${Number(exponent) - fraction.length + all.length - kept.length}`;
}

/**
 * `JSON.parse` for code that calculates: 1.50 is the number 1.5, and only a number JavaScript would
 * round becomes an object as in `parseExact`.
 */
export const parseNumbers = (text: string): Json =>
  // Up to 15 digits always survive.
  /[\d.]{16}|\de/i.test(text)
    ? parseUnless(text, (value, source) => digits(String(value)) === digits(source))
    : JSON.parse(text);

export const isRawJson = (value: unknown) => isRawJSON(value);
/** JSON has a negative zero, which `JSON.stringify` drops. */
export const negativeZero = rawJSON("-0");
