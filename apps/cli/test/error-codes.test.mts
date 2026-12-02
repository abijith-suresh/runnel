import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { errorRegistry, isErrorCode } from "../dist/error-codes.js";

test("every CLI and server error code is registered", async () => {
  const directory = fileURLToPath(new URL("../dist/", import.meta.url));
  const files = (await readdir(directory, { recursive: true })).filter(
    (file) => file.endsWith(".js") && file !== "error-codes.js" && !/^ui[/\\]/.test(file)
  );
  const codes = new Map<string, string>();
  for (const file of files) {
    const source = await readFile(join(directory, file), "utf8");
    // Typed constructors cover dynamic callers. Check literal envelopes and
    // the management HTTP message map, which is also part of the server.
    const patterns = [
      /\b(?:code|_tag|warning)\s*[:=]\s*"([A-Z][A-Za-z]+)"/g,
      /\b(?:failure|error|QueryError|PromptError|managerError)\(\s*"([A-Z][A-Za-z]+)"/g,
    ];
    if (file === "ui-protocol.js") patterns.push(/^\s+([A-Z][A-Za-z]+):\s*"/gm);
    if (file === "ui-server.js") patterns.push(/\bfail\(res, \d+, "([A-Z][A-Za-z]+)"/g);
    for (const pattern of patterns) {
      for (const [, code] of source.matchAll(pattern)) codes.set(code!, file);
    }
  }
  assert(codes.size > 50, "expected CLI and server diagnostic sites");
  for (const [code, file] of codes) {
    assert(isErrorCode(code), `${file} emits unregistered code ${code}`);
    assert(errorRegistry[code].message.trim(), `${code} needs a default message`);
    assert([0, 1].includes(errorRegistry[code].exitCode));
  }
});
