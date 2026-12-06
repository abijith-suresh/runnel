import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { referencePath, renderErrorTable, withErrorTable } from "./error-table.mjs";

test("the CLI reference error table matches the error registry", async () => {
  const current = readFileSync(referencePath, "utf8");
  assert.equal(
    withErrorTable(current, await renderErrorTable()),
    current,
    "The CLI reference error table is stale. Run npm run docs:errors."
  );
});

test("the table replaces only the marked region", () => {
  const document = "a\n<!-- error-codes:start -->\nold\n<!-- error-codes:end -->\nb\n";
  assert.equal(
    withErrorTable(document, "new"),
    "a\n<!-- error-codes:start -->\n\nnew\n\n<!-- error-codes:end -->\nb\n"
  );
  assert.throws(() => withErrorTable("no markers", "new"), /markers/);
});
