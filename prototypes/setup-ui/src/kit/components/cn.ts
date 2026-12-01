export type ClassValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ClassValue[]
  | Record<string, boolean | undefined>;

/** Joins class names, skipping empty values. Accepts Solid's array and object forms. */
export function cn(...values: ClassValue[]): string {
  const out: string[] = [];
  const add = (value: ClassValue) => {
    if (value === null || value === undefined || typeof value === "boolean") return;
    if (typeof value === "string" || typeof value === "number") {
      if (value !== "") out.push(String(value));
    } else if (Array.isArray(value)) {
      for (const v of value) add(v);
    } else {
      for (const [k, on] of Object.entries(value)) if (on) out.push(k);
    }
  };
  for (const v of values) add(v);
  return out.join(" ");
}
