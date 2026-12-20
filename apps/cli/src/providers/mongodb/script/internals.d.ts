declare module "mongodb/lib/cmap/connection.js" {
  import type { Document, MongoClient } from "mongodb";
  export class Connection {
    established: boolean;
    prepareCommand(
      db: string,
      command: Document,
      options: { session?: { client: MongoClient } }
    ): { command: Document };
  }
}
declare module "mongodb/lib/cursor/change_stream_cursor.js" {
  export class ChangeStreamCursor {}
}
declare module "mongodb/lib/cursor/run_command_cursor.js" {
  export class RunCommandCursor {}
}
