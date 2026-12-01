import assert from "node:assert/strict";
import test from "node:test";
import * as Result from "effect/Result";
import { resolveConnectionTarget } from "../dist/core/target.js";

const environments = new Map([
  [
    "work",
    {
      defaultConnection: "primary",
      connections: new Map([
        ["primary", { defaultDatabase: "app" }],
        ["other", { defaultDatabase: "reporting" }],
      ]),
    },
  ],
  ["personal", { connections: new Map([["local", {}]]) }],
]);

test("targets use connection and database defaults independently of discovery", () => {
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "work" }),
    Result.succeed({ env: "work", connection: "primary", db: "app" })
  );
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "work", db: "uncached" }),
    Result.succeed({ env: "work", connection: "primary", db: "uncached" })
  );
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "work", connection: "other" }),
    Result.succeed({ env: "work", connection: "other", db: "reporting" })
  );
});

test("targets require an explicit environment and use exact names", () => {
  assert.deepEqual(
    resolveConnectionTarget(environments, {}),
    Result.fail({ _tag: "EnvironmentRequired" })
  );
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "" }),
    Result.fail({ _tag: "EnvironmentNotFound", env: "" })
  );
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "personal", db: "app" }),
    Result.fail({ _tag: "ConnectionRequired", env: "personal" })
  );
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "personal", connection: "local" }),
    Result.fail({ _tag: "DatabaseRequired", env: "personal" })
  );
  assert.deepEqual(
    resolveConnectionTarget(environments, { env: "work", connection: "local" }),
    Result.fail({ _tag: "ConnectionNotFound", env: "work" })
  );
});
