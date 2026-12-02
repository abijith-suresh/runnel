import assert from "node:assert/strict";
import { credentialStore } from "../../dist/secrets.js";
import { workerOperations } from "../../dist/worker-operations.js";
import { decodeRequest, failure } from "../../dist/worker-protocol.js";
import { AsyncEntry } from "./catalog-vault.mjs";

const cursor = (items) => ({
  async *[Symbol.asyncIterator]() {
    yield* items;
  },
  next: async () => items[0],
  close: async () => {},
});
const queryTarget = ({ env, db }, { collection, format = "ejson" }) => ({
  env,
  db,
  collection,
  format,
});
const documentLimits = { documents: 1, bytes: 512 * 1024 };

function createFake() {
  const checkCredential = async (target) =>
    assert.match(await target.credential(), /^fake:\/\/|alternate-private-value/);
  return {
    name: "fake",
    schemes: ["fake"],
    validateConnection(uri) {
      assert.match(uri, /^fake:\/\//);
    },
    test: checkCredential,
    async listDatabases(target) {
      await checkCredential(target);
      return { databases: ["warehouse"], truncated: false };
    },
    async listCollections(target) {
      await checkCredential(target);
      return {
        ok: true,
        data: {
          env: target.env,
          db: target.db,
          collections: [{ name: "fake-users", type: "table" }],
          truncated: false,
        },
      };
    },
    async describe(target, request) {
      await checkCredential(target);
      return {
        ok: true,
        data: {
          ...queryTarget(target, request),
          metadata: { kind: "table" },
          indexes: [],
          truncated: false,
          limits: documentLimits,
        },
      };
    },
    async query(request, target) {
      await checkCredential(target);
      const base = queryTarget(target, request);
      return request.operation === "count"
        ? { ok: true, data: { ...base, count: 42 } }
        : {
            ok: true,
            data: {
              ...base,
              documents: [{ from: "fake" }],
              truncated: true,
              truncationReason: "documents",
              limits: documentLimits,
            },
          };
    },
    async scriptDatabase() {
      throw new Error("The fake provider does not run scripts.");
    },
    mapError: () => failure("DatabaseOperationFailed"),
    close: async () => {},
  };
}
const operations = workerOperations(
  process.env.RUNNEL_HOME,
  {
    async database(_key, uri, db) {
      return {
        command: async () => {},
        admin: () => ({
          listDatabases: async () => {
            if (uri.includes("denied")) throw { code: 13, message: uri };
            return { databases: [{ name: "identity" }, { name: "app" }] };
          },
        }),
        collection: () => ({
          find: () => cursor([{ from: db }, { extra: true }]),
          aggregate: (pipeline) =>
            cursor(pipeline.at(-1)?.$count ? [{ count: db === "app" ? 2 : 3 }] : [{ from: db }]),
          listIndexes: () => cursor([{ name: "_id_" }]),
        }),
        listCollections: ({ name }) => ({
          next: async () => ({ name, type: "collection" }),
          async *[Symbol.asyncIterator]() {
            if (db === "denied") throw { code: 13, message: uri };
            yield { name: db };
          },
          close: async () => {},
        }),
      };
    },
    close: async () => {},
  },
  credentialStore(async (id) => new AsyncEntry("runnel", id)),
  undefined,
  [createFake]
);

process.on("message", async (input) => {
  const message = decodeRequest(input);
  if (message.type === "shutdown") {
    await operations.close();
    process.send({ type: "shutdownComplete", id: message.id, closed: true }, () =>
      process.disconnect()
    );
  } else {
    process.send({
      type: "result",
      id: message.id,
      result: await operations.execute(message.request),
    });
  }
});
process.on("disconnect", () => void operations.close());
process.send({ type: "ready" });
