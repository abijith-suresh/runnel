import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  deleteCredential,
  readCredential,
  storeCredential,
} from "../apps/cli/src/server/credentials.ts";

if (process.argv[2]) {
  assert((await readCredential(process.argv[2])) === process.env.RUNNEL_CHECK_VALUE);
} else {
  const value = `synthetic-${randomUUID()}`;
  const reference = await storeCredential(value);
  try {
    execFileSync(process.execPath, [import.meta.filename, reference], {
      env: { ...process.env, RUNNEL_CHECK_VALUE: value },
      timeout: 15000,
    });
    assert((await readCredential(reference)) === value);
  } finally {
    await deleteCredential(reference);
  }
  await assert.rejects(readCredential(reference), { code: "CredentialNotFound" });
}
