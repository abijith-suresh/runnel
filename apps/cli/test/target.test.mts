import assert from "node:assert/strict";
import test from "node:test";
import * as Result from "effect/Result";
import { resolveConnectionTarget } from "../dist/core/target.js";

const refreshed = (knownDatabases: string[]) => ({
  refreshedAt: "2026-12-01T00:00:00.000Z",
  knownDatabases,
});
const environment = {
  connections: new Map([["primary", refreshed(["admin", "app", "local", "config"])]]),
};

test("each omitted selector resolves only a sole eligible choice", () => {
  const catalog = new Map([["work", environment]]);
  assert.deepEqual(
    resolveConnectionTarget(catalog, {}),
    Result.succeed({ env: "work", connection: "primary", db: "app" })
  );
  assert.deepEqual(
    resolveConnectionTarget(catalog, { db: "admin" }),
    Result.succeed({ env: "work", connection: "primary", db: "admin" })
  );
});

test("inference refuses zero choices and preserves exact explicit names", () => {
  assert.deepEqual(
    resolveConnectionTarget(new Map(), {}),
    Result.fail({ _tag: "EnvironmentRequired" })
  );
  const catalog = new Map([["empty", { connections: new Map() }]]);
  assert.deepEqual(
    resolveConnectionTarget(catalog, {}),
    Result.fail({ _tag: "ConnectionRequired", env: "empty" })
  );
  assert.deepEqual(
    resolveConnectionTarget(catalog, { env: "" }),
    Result.fail({ _tag: "EnvironmentNotFound", env: "" })
  );
  const systemOnly = new Map([
    ["work", { connections: new Map([["primary", refreshed(["admin", "config"])]]) }],
  ]);
  assert.deepEqual(
    resolveConnectionTarget(systemOnly, {}),
    Result.fail({ _tag: "DatabaseRequired", env: "work", connection: "primary" })
  );
});

test("an explicit system database must be in the cache", () => {
  const catalog = new Map([
    ["work", { connections: new Map([["primary", refreshed(["app", "config"])]]) }],
  ]);
  assert.deepEqual(
    resolveConnectionTarget(catalog, { db: "local" }),
    Result.fail({ _tag: "DatabaseNotFound", env: "work", connection: "primary" })
  );
});
