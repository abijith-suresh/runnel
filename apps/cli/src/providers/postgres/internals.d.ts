declare module "pg/lib/client.js" {
  import { Client as Base, type ClientConfig } from "pg";
  import type Connection from "pg/lib/connection.js";
  export default class Client extends Base {
    constructor(config: { [Key in keyof ClientConfig]: ClientConfig[Key] | undefined });
    readonly connection: Connection;
    readonly processID: number;
    readonly secretKey: number;
    enableChannelBinding: boolean;
    readonly saslSession: { mechanism: string } | null | undefined;
  }
}
declare module "pg/lib/query.js" {
  import { Query as Base, type FieldDef } from "pg";
  import type Connection from "pg/lib/connection.js";
  export type Result = {
    command: string | null;
    rowCount: number | null;
    rows: Record<string | number, unknown>[];
    fields: FieldDef[];
  };
  export default class Query extends Base {
    constructor(config: {
      text: string;
      values: unknown[];
      rowMode?: "array" | undefined;
      types: { getTypeParser(type: number): (text: string) => unknown };
      callback(error: Error | null, results: Result | Result[]): void;
    });
    readonly text: string;
    prepare(connection: Connection): void;
    handleCopyInResponse(connection: Connection): void;
    handleCopyData(): void;
  }
}
declare module "pg/lib/crypto/cert-signatures.js" {
  export function signatureAlgorithmHashFromCertificate(certificate: Buffer): string;
}
declare module "pg/lib/connection.js" {
  import type { Duplex } from "node:stream";
  import { Connection as Base } from "pg";
  export default class Connection extends Base {
    connect(port: number | string, host?: string): void;
    attachListeners(stream: Duplex): void;
    requestSsl(): void;
    cancel(processID: number, secretKey: number): void;
  }
}
declare module "pg/lib/utils.js" {
  export function prepareValue(value: unknown): string | null;
}
