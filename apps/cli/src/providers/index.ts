import {
  type OperationName,
  type ProviderId,
  type ProviderInfo,
  RunnelError,
} from "../protocol.ts";
import type { Provider, StartScript } from "./provider.ts";

/** Each part loads on its own, so a database type nobody uses costs nothing. */
export const providers: Record<
  ProviderId,
  { client: () => Promise<Provider>; script?: () => Promise<StartScript> }
> = {
  mongodb: {
    client: async () => (await import("./mongodb/index.ts")).mongodb,
    script: async () => (await import("./mongodb/script/driver.ts")).startScript,
  },
};

/** The SQL command for what only document databases have. */
const sqlCommands: Partial<Record<OperationName, string>> = {
  collections: "tables",
  find: "query",
  count: "query",
  aggregate: "query",
};

/** Doesn't say which command it was, because `export` arrives as `find`. */
export function unsupported({ name }: ProviderInfo, operation: OperationName) {
  const other = sqlCommands[operation];
  return new RunnelError(
    "OperationUnsupported",
    `${name} does not support this command.${other ? ` Use runnel ${other} instead.` : ""}`
  );
}
