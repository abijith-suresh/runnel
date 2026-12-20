import { EventEmitter, once } from "node:events";
import { createServer, type Socket } from "node:net";
import type { TestContext } from "node:test";
import { BSON, type Document } from "mongodb";

type Options = {
  databases?: string[];
  collections?: string[];
  documents?: Document[];
  byCollection?: Record<string, Document[]>;
  onCommand?: (command: Document) => Document | undefined | Promise<Document | undefined>;
};

function request(frame: Buffer): Document {
  // Drivers still send the initial hello as OP_QUERY.
  if (frame.readInt32LE(12) === 2004)
    return BSON.deserialize(frame.subarray(frame.indexOf(0, 20) + 9));
  const body = BSON.deserialize(frame.subarray(21, 21 + frame.readInt32LE(21)));
  // OP_MSG writes put documents and updates in separate sequences.
  let offset = 21 + frame.readInt32LE(21);
  while (offset < frame.length) {
    const end = offset + 1 + frame.readInt32LE(offset + 1);
    const name = frame.toString("utf8", offset + 5, frame.indexOf(0, offset + 5));
    offset += 6 + name.length;
    const batch: Document[] = [];
    while (offset < end) {
      const size = frame.readInt32LE(offset);
      batch.push(BSON.deserialize(frame.subarray(offset, offset + size)));
      offset += size;
    }
    body[name] = batch;
  }
  return body;
}

export async function mongod(t: TestContext, options: Options = {}) {
  const commands: Document[] = [];
  const events = new EventEmitter();
  const sockets = new Set<Socket>();
  const defaults = options.documents ?? [];
  const cursors = new Map<number, Document[]>();
  let nextId = 0;
  const hello = {
    isWritablePrimary: true,
    ismaster: true,
    helloOk: true,
    minWireVersion: 0,
    maxWireVersion: 25,
    logicalSessionTimeoutMinutes: 30,
  };

  function reply(name: string, command: Document) {
    const {
      $db,
      filter,
      skip = 0,
      limit,
      batchSize,
      pipeline,
      cursor,
      collection,
      cursors: killed,
      documents: inserted,
    } = command;
    const documents = options.byCollection?.[command[name]] ?? defaults;
    const matching = (query: Document = {}) =>
      options.byCollection
        ? documents.filter((doc) =>
            Object.entries(query).every(([key, value]) => doc[key] === value)
          )
        : documents;
    const ns = (name: string) => `${$db}.${name}`;
    const batch = (collection: string, items: Document[], size = items.length) => {
      const id = items.length > size ? ++nextId : 0;
      if (id) cursors.set(id, items.slice(size));
      return {
        cursor: {
          id: BSON.Long.fromNumber(id),
          ns: ns(collection),
          firstBatch: items.slice(0, size),
        },
      };
    };
    switch (name) {
      case "ismaster":
      case "hello":
        return hello;
      case "saslStart":
        return { ok: 0, code: 18, errmsg: "Authentication failed" };
      case "listDatabases":
        return { databases: (options.databases ?? ["shop"]).map((name) => ({ name })) };
      case "listCollections": {
        const selected = filter?.name;
        const names = (
          options.collections ??
          (options.byCollection ? Object.keys(options.byCollection) : ["items"])
        ).filter((name) => !selected || name === selected);
        return batch(
          "$cmd.listCollections",
          names.map((name) => ({ name, type: "collection" }))
        );
      }
      case "listIndexes":
        return batch(command[name], [{ name: "_id_", key: { _id: 1 } }]);
      case "find":
        return batch(
          command[name],
          matching(filter).slice(skip, limit ? skip + Math.abs(limit) : undefined),
          batchSize
        );
      case "aggregate": {
        const count = pipeline.at(-1)?.$count;
        return batch(
          command[name],
          count ? [{ [count]: matching(pipeline[0]?.$match).length }] : documents,
          cursor?.batchSize
        );
      }
      case "getMore": {
        const id = command[name];
        const items = cursors.get(id) ?? [];
        const nextBatch = items.splice(0, batchSize ?? items.length);
        if (!items.length) cursors.delete(id);
        return {
          cursor: {
            id: BSON.Long.fromNumber(items.length ? id : 0),
            ns: ns(collection),
            nextBatch,
          },
        };
      }
      case "killCursors":
        for (const id of killed) cursors.delete(id);
        return { cursorsKilled: killed };
      case "count":
        return { n: documents.length };
      case "insert":
        documents.push(...inserted);
        return { n: inserted.length };
      case "update":
        return { n: 1, nModified: 1 };
      case "ping":
      case "killSessions":
      case "endSessions":
      case "commitTransaction":
      case "abortTransaction":
        return {};
      default:
        return { ok: 0, code: 59, errmsg: "Unexpected command" };
    }
  }

  async function respond(socket: Socket, frame: Buffer) {
    const command = request(frame);
    const name = Object.keys(command)[0] ?? "";
    commands.push(command);
    events.emit(name, command);
    const body = (await options.onCommand?.(command)) ?? reply(name, command);
    const data = BSON.serialize({ ok: 1, ...body });
    const legacy = frame.readInt32LE(12) === 2004;
    const header = Buffer.alloc(legacy ? 36 : 21);
    header.writeInt32LE(header.length + data.length);
    header.writeInt32LE(frame.readInt32LE(4), 8);
    header.writeInt32LE(legacy ? 1 : 2013, 12);
    if (legacy) header.writeInt32LE(1, 32);
    if (!socket.destroyed) socket.write(Buffer.concat([header, data]));
  }

  const server = createServer((socket) => {
    socket.unref();
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    let input = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      input = Buffer.concat([input, chunk]);
      while (input.length >= 4 && input.length >= input.readInt32LE()) {
        const length = input.readInt32LE();
        void respond(socket, input.subarray(0, length));
        input = input.subarray(length);
      }
    });
  });
  // A failed hook skips the ones after it. Do not let that keep the test process running.
  server.unref();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await server[Symbol.asyncDispose]();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No TCP port");
  return {
    uri: `mongodb://127.0.0.1:${address.port}/?directConnection=true`,
    commands,
    async waitFor(name: string): Promise<Document> {
      return (
        commands.find((command) => Object.hasOwn(command, name)) ?? (await once(events, name))[0]
      );
    },
  };
}
