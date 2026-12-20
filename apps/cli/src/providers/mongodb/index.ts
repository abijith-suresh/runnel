import { BSON } from "mongodb";
import { ConnectionString } from "mongodb-connection-string-url";
import { LIMITS, RunnelError } from "../../protocol.ts";
import type { Provider, ProviderClient } from "../provider.ts";
import { failure, number, openClient } from "./client.ts";
import { filter, pipeline, sort } from "./input.ts";
import { collect, encode } from "./output.ts";

// Keep every BSON type as it was stored, including regular expressions JavaScript cannot hold.
const exact = { promoteValues: false, bsonRegExp: true };

async function query<A>(run: () => Promise<A>) {
  try {
    return await run();
  } catch (error) {
    throw failure(error);
  }
}

function open(uri: string): ProviderClient {
  const client = openClient(uri);
  return {
    databases: (signal) =>
      query(async () => {
        const options = { signal, nameOnly: true, authorizedDatabases: true };
        const { databases } = await client.db("admin").admin().listDatabases(options);
        const names = databases.map((item) => item.name).sort();
        return { databases: names.slice(0, LIMITS.names), truncated: names.length > LIMITS.names };
      }),
    collections: (db, signal) =>
      query(async () => {
        const cursor = client
          .db(db)
          .listCollections({}, { signal, nameOnly: true, authorizedCollections: true });
        const collections = [];
        for await (const { name, type } of cursor) {
          if (collections.length === LIMITS.names) return { collections, truncated: true };
          collections.push({ name, type: type ?? "unknown" });
        }
        return { collections, truncated: false };
      }),
    describe: (db, { collection, format }, signal) =>
      query(async () => {
        const database = client.db(db);
        const options = { signal, ...exact };
        for await (const item of database.listCollections({ name: collection }, options)) {
          const metadata = encode(item, format);
          const bytes = Buffer.byteLength(JSON.stringify(metadata));
          if (bytes + 2 > LIMITS.resultBytes) throw new RunnelError("ResultTooLarge");
          if (item.type === "view") return { metadata, indexes: [], truncated: false as const };
          const cursor = database.collection(collection).listIndexes(options);
          const { documents, truncated } = await collect(cursor, format, LIMITS.documents, bytes);
          return { metadata, indexes: documents, truncated };
        }
        throw new RunnelError("CollectionNotFound");
      }),
    find: (db, input, signal) =>
      query(async () => {
        const limit = input.limit ?? LIMITS.defaultDocuments;
        const cursor = client
          .db(db)
          .collection(input.collection)
          .find(filter(input.filter), {
            signal,
            ...exact,
            limit: limit + 1,
            skip: input.skip ?? 0,
            batchSize: Math.min(limit + 1, 100),
            ...(input.sort === undefined ? {} : { sort: sort(input.sort) }),
            ...(input.projection === undefined ? {} : { projection: filter(input.projection) }),
          });
        return collect(cursor, input.format, limit);
      }),
    count: (db, input, signal) =>
      query(async () => {
        const cursor = client
          .db(db)
          .collection(input.collection)
          .aggregate([{ $match: filter(input.filter) }, { $count: "count" }], {
            signal,
            ...exact,
          });
        for await (const { count } of cursor) {
          const n = number(count);
          if (!Number.isInteger(n) || n < 0) throw new RunnelError("ResultInvalid");
          if (!Number.isSafeInteger(n)) throw new RunnelError("ResultInexact");
          return n;
        }
        return 0;
      }),
    aggregate: (db, input, signal) =>
      query(async () => {
        const limit = input.limit ?? LIMITS.defaultDocuments;
        const cursor = client
          .db(db)
          .collection(input.collection)
          .aggregate(pipeline(input.pipeline), {
            signal,
            ...exact,
            batchSize: Math.min(limit + 1, 100),
          });
        return collect(cursor, input.format, limit);
      }),
    endSessions: (ids) =>
      query(async () => {
        for (let i = 0; i < ids.length; i += 1000) {
          const killSessions = ids.slice(i, i + 1000).map((id) => ({ id: new BSON.UUID(id) }));
          await client
            .db("admin")
            .command({ killSessions, maxTimeMS: 1000 }, { signal: AbortSignal.timeout(1500) });
        }
      }),
    close: () => query(() => client.close()),
  };
}

export const mongodb: Provider = {
  name: "mongodb",
  schemes: ["mongodb", "mongodb+srv"],
  script: new URL("./mongodb-script.js", import.meta.url),
  hosts(uri) {
    openClient(uri);
    const { hosts } = new ConnectionString(uri);
    // The driver accepts an empty host and one followed by a space.
    if (!hosts.every((host) => /^[^@/?\s]+$/.test(host)))
      throw new RunnelError("ConnectionInvalid");
    return hosts.join(",");
  },
  open,
};
