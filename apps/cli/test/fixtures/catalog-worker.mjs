import assert from "node:assert/strict";
import { credentialStore } from "../../dist/secrets.js";
import { workerOperations } from "../../dist/worker-operations.js";
import { decodeRequest, failure } from "../../dist/worker-protocol.js";
import { AsyncEntry } from "./catalog-vault.mjs";

const unused = async () => {
  throw new Error("The fake provider only exercises discovery.");
};
/** @type {import("../../dist/providers/provider.js").Provider} */
const fake = {
  name: "fake",
  schemes: ["fake"],
  validateConnection: () => undefined,
  test: async (target) => assert.match(await target.credential(), /alternate-private-value/),
  async listDatabases(target) {
    await this.test(target);
    return { databases: ["fake_db"], truncated: false };
  },
  listCollections: unused,
  describe: unused,
  query: unused,
  runScript: unused,
  mapError: () => failure("FakeFailure", "Fake provider failed."),
  close: async () => {},
};
const operations = workerOperations(
  process.env.RUNNEL_HOME,
  {
    async database(_key, uri, db) {
      return {
        command: async () => {},
        admin: () => ({
          listDatabases: async () => {
            if (uri.includes("denied")) throw { code: 13, message: uri };
            return { databases: [{ name: "reporting" }, { name: "app" }] };
          },
        }),
        listCollections: () => ({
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
  [fake]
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
