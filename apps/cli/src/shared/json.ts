import type { Json } from "../protocol.ts";

// TypeScript doesn't declare this part of ES2026 yet.
const { parse, rawJSON } = JSON as unknown as {
  parse: (
    text: string,
    reviver: (key: string, value: unknown, context: { source?: string }) => unknown
  ) => Json;
  rawJSON: (text: string) => Json;
};

/**
 * `JSON.parse` that keeps every digit. A number JavaScript would round or rewrite, such as
 * 9007199254740993 or 1.50, becomes an object that `JSON.stringify` writes as it was. Only one
 * `JSON.stringify` does, so whoever parses the text again needs this too.
 */
export const parseExact = (text: string): Json =>
  parse(text, (_key, value, { source }) =>
    typeof value === "number" && source !== undefined && String(value) !== source
      ? rawJSON(source)
      : value
  );
