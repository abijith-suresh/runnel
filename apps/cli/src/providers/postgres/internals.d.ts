declare module "pg/lib/client.js" {
  import { Client as Base, type ClientConfig } from "pg";
  export default class Client extends Base {
    constructor(config: { [Key in keyof ClientConfig]: ClientConfig[Key] | undefined });
    readonly processID: number;
    readonly secretKey: number;
  }
}
declare module "pg/lib/connection.js" {
  import { Connection as Base } from "pg";
  export default class Connection extends Base {
    connect(port: number | string, host?: string): void;
    requestSsl(): void;
    cancel(processID: number, secretKey: number): void;
  }
}
declare module "pg/lib/utils.js" {
  export function prepareValue(value: unknown): string | null;
}
