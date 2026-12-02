import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import * as Effect from "effect/Effect";
import { BSON, MongoServerError } from "mongodb";
import { startDaemon } from "../../dist/daemon-server.js";
import { createMongoPool } from "../../dist/providers/mongodb/pool.js";
import { createScriptMongoPool } from "../../dist/providers/mongodb/script-sessions.js";
import { startScriptChild } from "../../dist/script-child.js";
import { executeScriptThread } from "../../dist/script-thread.js";
import { credentialStore } from "../../dist/secrets.js";
import { workerOperations } from "../../dist/worker-operations.js";
import { failure } from "../../dist/worker-protocol.js";

const home = process.env.RUNNEL_HOME;
const record = (event) =>
  appendFileSync(
    join(home, isMainThread ? "pool-events" : "script-pool-events"),
    `${event} ${process.pid}\n`
  );
const documents = () => [{ name: "owned_collection", type: "collection" }];
const createFake = () => ({
  name: "fake",
  schemes: ["fake"],
  async scriptDatabase(target) {
    const credential = await target.credential();
    return {
      databaseName: target.db,
      rows() {
        if (credential !== "fake://fixture.invalid/warehouse") throw new Error(credential);
        return [{ provider: "fake", database: target.db }];
      },
    };
  },
  mapError: () => failure("DatabaseOperationFailed"),
  async close() {},
});
class DriverHandle {}
const driverHandle = (properties) => Object.assign(new DriverHandle(), properties);
const driver = (uri, options) => {
  let started;
  const lsid = { id: new BSON.UUID("42c1d8d9-0b17-4afd-9cbe-b326a9ce54a1") };
  const commandStarted = (commandName) => started?.({ commandName, command: { lsid } });
  if (!isMainThread) record(`timeout-ms=${options.timeoutMS}`);
  record("open");
  const saved = new Map();
  return {
    on(event, listener) {
      if (event === "commandStarted") started = listener;
    },
    db: (name) =>
      driverHandle({
        databaseName: name,
        client: {
          uri,
          credentials: { username: "fixture-user", password: "fixture-password" },
        },
        async command(command) {
          if (
            name !== "admin" ||
            !command.killSessions?.some(({ id }) =>
              Buffer.from(id.buffer).equals(Buffer.from(lsid.id.buffer))
            )
          )
            throw new Error("Expected killSessions with the command's lsid.");
          record("kill-sessions");
        },
        collection: (collectionName) =>
          driverHandle({
            client: { uri },
            async insertOne(document, { signal }) {
              signal.throwIfAborted();
              commandStarted("find");
              if (name === "readonly") throw { code: 13, message: uri };
              if (saved.has(JSON.stringify([name, collectionName])))
                throw new MongoServerError({ code: 11000, errmsg: "Duplicate key" });
              document._id ??= "assigned-id";
              saved.set(JSON.stringify([name, collectionName]), document);
              return { acknowledged: true };
            },
            async findOne(_filter, { signal }) {
              signal.throwIfAborted();
              commandStarted("find");
              if (collectionName === "unawaited") {
                record("script-query-start");
                await new Promise((resolve) =>
                  signal.addEventListener("abort", resolve, { once: true })
                );
                record("script-query-aborted");
                signal.throwIfAborted();
              }
              return saved.get(JSON.stringify([name, collectionName])) ?? null;
            },
            find() {
              let read = false;
              return driverHandle({
                client: { uri },
                async *[Symbol.asyncIterator]() {
                  let item = await this.next();
                  while (item) {
                    yield item;
                    item = await this.next();
                  }
                },
                limit() {
                  return this;
                },
                async next() {
                  if (read) return null;
                  read = true;
                  return saved.get(JSON.stringify([name, collectionName])) ?? null;
                },
                async close() {},
              });
            },
          }),
        listCollections: (_filter, options) => ({
          async *[Symbol.asyncIterator]() {
            if (name === "driver-hang") {
              record("driver-start");
              const signal = options.signal;
              await new Promise((_resolve, reject) => {
                const abort = () => {
                  record("driver-abort");
                  reject(signal.reason);
                };
                if (signal.aborted) abort();
                else signal.addEventListener("abort", abort, { once: true });
              });
            }
            yield* documents();
          },
          async close() {},
        }),
      }),
    async close() {
      record("close");
    },
  };
};
const operations = (pool = createMongoPool(driver)) =>
  workerOperations(
    home,
    pool,
    {
      ...credentialStore(),
      read: (reference) =>
        Effect.succeed(
          reference.endsWith("/fake")
            ? "fake://fixture.invalid/warehouse"
            : "mongodb://fixture-user:fixture-password@fixture.invalid/accounts"
        ),
    },
    undefined,
    [createFake]
  );
if (!isMainThread)
  await executeScriptThread((deadline, report) =>
    operations(createScriptMongoPool(deadline, report, driver))
  );
else if (process.send) startScriptChild(new URL(import.meta.url));
else {
  const server = await startDaemon(home, {
    openOperations: async () => operations(),
    scriptEntrypoint: new URL(import.meta.url),
  });
  writeFileSync(join(home, "ready"), String(server.descriptor.pid));
  process.on("SIGTERM", () => void server.stop());
  await server.closed;
}
