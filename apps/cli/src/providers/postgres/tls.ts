import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ConnectionOptions, createSecureContext, getCACertificates } from "node:tls";
import { RunnelError } from "../../protocol.ts";
import type { Config } from "./uri.ts";

const { APPDATA = "" } = process.env;
const defaults =
  process.platform === "win32" ? join(APPDATA, "postgresql") : join(homedir(), ".postgresql");

function file(given: string | undefined, name: string) {
  const path = given ?? join(defaults, name);
  if (given || existsSync(path)) return readFileSync(path);
}

/**
 * The ways to connect, in order, which are the ones `psql` tries for the same connection string.
 * `verify-full` differs: without a root certificate file it trusts Node's certificate authorities,
 * where `psql` gives up.
 */
export function attempts(config: Config): (false | ConnectionOptions)[] {
  const { sslmode, sslrootcert } = config;
  if (sslmode === "disable") return [false];
  const system = sslrootcert === "system";
  let tls: ConnectionOptions;
  let trusted: boolean;
  try {
    const ca = system ? getCACertificates("system") : file(sslrootcert, "root.crt");
    trusted = !!ca;
    const cert = file(config.sslcert, "postgresql.crt");
    const key = cert && file(config.sslkey, "postgresql.key");
    const secureContext = createSecureContext({
      ...(ca && { ca }),
      ...(cert && { cert }),
      ...(key && { key }),
      ...(config.sslpassword && { passphrase: config.sslpassword }),
    });
    tls = { secureContext };
  } catch {
    throw new RunnelError(
      "ConnectionInvalid",
      "Can't use a certificate file that the connection string needs."
    );
  }
  if (sslmode !== "verify-full") {
    // Any mode checks who signed the certificate once there is a root certificate to check it with.
    if (trusted) tls.checkServerIdentity = () => undefined;
    else if (sslmode !== "verify-ca") tls.rejectUnauthorized = false;
    else throw new RunnelError("ConnectionInvalid", "sslmode=verify-ca needs an sslrootcert.");
  }
  if (sslmode === "allow") return [false, tls];
  return sslmode === "prefer" ? [tls, false] : [tls];
}
