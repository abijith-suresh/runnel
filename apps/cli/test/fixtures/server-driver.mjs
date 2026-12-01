import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { startDaemon } from "../../dist/daemon-server.js";
import { createMongoPool } from "../../dist/providers/mongodb/pool.js";
import { credentialStore } from "../../dist/secrets.js";
import { workerOperations } from "../../dist/worker-operations.js";

const home = process.env.RUNNEL_HOME;
const record = (event) => appendFileSync(join(home, "pool-events"), `${event} ${process.pid}\n`);
const documents = () => [{ name: "owned_collection", type: "collection" }];
const server = await startDaemon(home, {
  openOperations: async () =>
    workerOperations(
      home,
      createMongoPool(() => {
        record("open");
        return {
          db: () => ({
            listCollections: () => ({
              async *[Symbol.asyncIterator]() {
                yield* documents();
              },
              async close() {},
            }),
          }),
          async close() {
            record("close");
          },
        };
      }),
      { ...credentialStore(), read: () => Effect.succeed("mongodb://fixture.invalid/accounts") }
    ),
  scriptEntrypoint: new URL("./script-worker.mjs", import.meta.url),
});
writeFileSync(join(home, "ready"), String(server.descriptor.pid));
process.on("SIGTERM", () => void server.stop());
await server.closed;
