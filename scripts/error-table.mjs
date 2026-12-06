import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const referencePath = resolve(root, "apps/cli/README.md");
const start = "<!-- error-codes:start -->";
const end = "<!-- error-codes:end -->";

/** Render the registry as a Markdown table. Reads the built CLI, so build first. */
export async function renderErrorTable() {
  const { errorCodes, errorRegistry } = await import(
    pathToFileURL(resolve(root, "apps/cli/dist/error-codes.js")).href
  );
  const rows = errorCodes.map(
    (code) => `| \`${code}\` | ${errorRegistry[code].message.replaceAll("|", "\\|")} |`
  );
  return ["| Code | Default message |", "| --- | --- |", ...rows].join("\n");
}

/** Replace the text between the error-code markers. */
export function withErrorTable(document, table) {
  const from = document.indexOf(start);
  const to = document.indexOf(end);
  if (from < 0 || to < from) throw new Error(`Missing ${start} and ${end} markers.`);
  return `${document.slice(0, from + start.length)}\n\n${table}\n\n${document.slice(to)}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const current = readFileSync(referencePath, "utf8");
  const next = withErrorTable(current, await renderErrorTable());
  if (process.argv.includes("--check")) {
    if (next !== current) {
      console.error("The CLI reference error table is stale. Run npm run docs:errors.");
      process.exit(1);
    }
  } else if (next !== current) {
    writeFileSync(referencePath, next);
  }
}
