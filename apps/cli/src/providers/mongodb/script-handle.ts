import type { AbstractCursor, Collection, Db } from "mongodb";
import { QueryError } from "../../query-input.js";
import { type ScriptHandle, type ScriptMethod, scriptHandle } from "../../script-handles.js";

type Receiver = Db | Collection | AbstractCursor;
const driverMethod = (receiver: Receiver, name: string, args: unknown[]) => {
  const method: unknown = Reflect.get(receiver, name);
  if (typeof method !== "function") throw new QueryError("ProviderOperationUnsupported");
  return Reflect.apply(method, receiver, args) as unknown;
};

export function mongoScriptHandle(db: Db, name: string, signal: AbortSignal): ScriptHandle {
  // Expose only documented operations. Driver internals, clients, sessions and
  // error objects never cross this boundary.
  const withOptions = (args: unknown[], index: number) => {
    const options = args[index];
    if (options != null && (typeof options !== "object" || Array.isArray(options)))
      throw new QueryError("InputInvalid");
    const updated = args.slice(0, index + 1);
    updated[index] = { ...(options as object), signal };
    return updated;
  };
  const operations = (receiver: Receiver, names: Record<string, number>) =>
    Object.fromEntries(
      Object.entries(names).map(([method, options]): [string, ScriptMethod] => [
        method,
        { invoke: (args) => driverMethod(receiver, method, withOptions(args, options)) },
      ])
    );
  const cursor = (value: AbstractCursor): ScriptHandle =>
    scriptHandle({
      kind: "cursor",
      properties: {},
      close: () => value.close(),
      methods: {
        ...Object.fromEntries(
          ["sort", "skip", "limit", "project", "batchSize", "collation", "hint"].map(
            (method): [string, ScriptMethod] => [
              method,
              {
                chain: "self",
                invoke: (args) => {
                  driverMethod(value, method, args);
                },
              },
            ]
          )
        ),
        next: { invoke: () => value.next() },
        tryNext: { invoke: () => value.tryNext() },
        hasNext: { invoke: () => value.hasNext() },
        toArray: { invoke: () => value.toArray() },
        close: { invoke: () => value.close() },
      },
    });
  const cursorMethod = (receiver: Receiver, method: string, options: number): ScriptMethod => ({
    chain: "new",
    invoke: (args) =>
      cursor(driverMethod(receiver, method, withOptions(args, options)) as AbstractCursor),
  });
  const collection = (value: Collection, collectionName: string): ScriptHandle =>
    scriptHandle({
      kind: "collection",
      properties: { collectionName, dbName: name },
      methods: {
        find: cursorMethod(value, "find", 1),
        aggregate: cursorMethod(value, "aggregate", 1),
        listIndexes: cursorMethod(value, "listIndexes", 0),
        ...operations(value, {
          findOne: 1,
          countDocuments: 1,
          estimatedDocumentCount: 0,
          distinct: 2,
          insertOne: 1,
          insertMany: 1,
          updateOne: 2,
          updateMany: 2,
          replaceOne: 2,
          deleteOne: 1,
          deleteMany: 1,
          findOneAndUpdate: 2,
          findOneAndReplace: 2,
          findOneAndDelete: 1,
          bulkWrite: 1,
          createIndex: 1,
          createIndexes: 1,
          dropIndex: 1,
          dropIndexes: 0,
          drop: 0,
          indexes: 0,
        }),
      },
    });
  return scriptHandle({
    kind: "database",
    properties: { databaseName: name },
    methods: {
      collection: {
        chain: "new",
        invoke: ([collectionName, options]) => {
          if (typeof collectionName !== "string") throw new QueryError("InputInvalid");
          return collection(
            db.collection(collectionName, options as Parameters<Db["collection"]>[1]),
            collectionName
          );
        },
      },
      listCollections: cursorMethod(db, "listCollections", 1),
      aggregate: cursorMethod(db, "aggregate", 1),
      ...operations(db, { command: 1, dropCollection: 1, dropDatabase: 0 }),
    },
  });
}
