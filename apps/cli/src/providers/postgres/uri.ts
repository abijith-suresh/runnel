import { userInfo } from "node:os";
import { isAbsolute } from "node:path";
import { RunnelError } from "../../protocol.ts";
import { type Leaks, leaksAny } from "../sql/errors.ts";

const sslModes = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full"] as const;
type SslMode = (typeof sslModes)[number];

/** What a connection string says, as `psql` reads it. Nothing else of it goes any further. */
export type Config = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string | undefined;
  options: string | undefined;
  sslmode: SslMode;
  /** Absolute paths, or "system" for the operating system's certificates. */
  sslrootcert: string | undefined;
  sslcert: string | undefined;
  sslkey: string | undefined;
  sslpassword: string | undefined;
  /** For people, without anything the catalog can't store. */
  shown: string;
  leaks: Leaks;
};

const invalid = (message?: string) => new RunnelError("ConnectionInvalid", message);

/**
 * Refuses anything that would put a piece of the password into the host, the database or an error,
 * as an unescaped `/`, `?` or `#` in it does.
 */
function parse(uri: string) {
  if (/^\w+:\/\/(?:[^/?#]*@)?[^/?#@]*,/.test(uri))
    throw invalid("Runnel connects to one Postgres host. Name only one in the connection string.");
  try {
    if (/\s/.test(uri)) throw invalid();
    // A socket's string has a user and no host, which no URL can have.
    const url = new URL(uri.replace(/^(\w+:\/\/[^/?#]*@)(?=[/?]|$)/, "$1localhost"));
    if (url.hash || /@/.test(url.pathname + url.search)) throw invalid();
    return {
      url,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      host: decodeURIComponent(url.hostname).replace(/^\[(.*)\]$/, "$1"),
      database: decodeURIComponent(url.pathname.slice(1)),
    };
  } catch {
    throw invalid();
  }
}

export function readUri(uri: string): Config {
  const { url, ...given } = parse(uri);
  // `psql` keeps a plus sign, which URLSearchParams reads as a space.
  const query = new URLSearchParams(url.search.replaceAll("+", "%2B"));
  const param = (name: string) => query.get(name) || undefined;

  const host = param("host") ?? (given.host || "localhost");
  const directory = host.startsWith("/");
  if (!directory && !/^[^@/?#\s,%]+$/.test(host)) throw invalid();
  const port = Number(param("port") ?? (url.port || 5432));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid();
  const typed = param("port") ?? url.port;
  const name = directory ? `unix:${host.split("/").findLast(Boolean)}` : host;
  const address = host.includes(":") && !directory ? `[${host}]` : name;

  const sslrootcert = param("sslrootcert");
  const mode =
    sslrootcert === "system"
      ? "verify-full"
      : (param("sslmode") ?? (param("ssl") === "true" ? "require" : "prefer"));
  const sslmode = sslModes.find((known) => known === mode);
  if (!sslmode) throw invalid(`sslmode takes ${sslModes.join(", ")}.`);
  const files = { sslrootcert, sslcert: param("sslcert"), sslkey: param("sslkey") };
  for (const path of Object.values(files))
    if (path && path !== "system" && !isAbsolute(path))
      throw invalid("Use absolute paths for the certificate files in the connection string.");

  const password = param("password") ?? given.password;
  const sslpassword = param("sslpassword");
  return {
    host,
    port,
    user: param("user") ?? (given.user || userInfo().username),
    password,
    database: param("dbname") ?? (given.database || undefined),
    options: param("options"),
    sslmode,
    ...files,
    sslpassword,
    shown: `${/[@/?\s]/.test(address) ? "unix" : address}${typed ? `:${typed}` : ""}`,
    leaks: leaksAny(uri, url.password, password, sslpassword),
  };
}
