import { userInfo } from "node:os";
import { isAbsolute } from "node:path";
import { RunnelError } from "../../protocol.ts";
import { type Leaks, leaksAny } from "../sql/errors.ts";

const sslModes = ["disable", "allow", "prefer", "require", "verify-ca", "verify-full"] as const;
type SslMode = (typeof sslModes)[number];
/** The parameters for a safe connection that Runnel follows. */
const safety = [
  ...["sslmode", "ssl", "sslrootcert", "sslcert", "sslkey", "sslpassword"],
  ...["requiressl", "channel_binding", "gssencmode"],
];
/** The ones it can't. A service file can hold any other parameter. */
const unsupported = [
  ...["require_auth", "requirepeer", "min_protocol_version"],
  ...["service", "servicefile"],
];
const channelBindings = ["disable", "prefer", "require"] as const;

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
  channelBinding: (typeof channelBindings)[number];
  /** For people, without anything the catalog can't store. */
  shown: string;
  leaks: Leaks;
};

const invalid = (message?: string) => new RunnelError("ConnectionInvalid", message);
const severalHosts = () =>
  invalid("Runnel connects to one Postgres host. Name only one in the connection string.");

/**
 * Refuses anything that would put a piece of the password into the host, the database or an error,
 * as an unescaped `/`, `?` or `#` in it does.
 */
function parse(uri: string) {
  if (/^\w+:\/\/(?:[^/?#]*@)?[^/?#@]*,[^/?#@]*(?:[/?#]|$)/.test(uri)) throw severalHosts();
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
  const param = (name: string) => query.getAll(name).at(-1) || undefined;

  const host = param("host") ?? (given.host || "localhost");
  const directory = host.startsWith("/");
  if (host.includes(",")) throw severalHosts();
  if (!directory && !/^[^@/?#\s,%]+$/.test(host)) throw invalid();
  const port = Number(param("port") ?? (url.port || 5432));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid();
  const typed = param("port") ?? url.port;
  const name = directory ? `unix:${host.split("/").findLast(Boolean)}` : host;
  const address = host.includes(":") && !directory ? `[${host}]` : name;

  // To ignore one of these would connect with less protection than the person asked for.
  let mode = "prefer";
  for (const [name, value] of query) {
    if (unsupported.includes(name))
      throw invalid(`Runnel can't do what ${name} asks for. Remove it from the connection string.`);
    if (/^(ssl|gssenc|require|channel)/i.test(name) && !safety.includes(name))
      throw invalid(
        `For a safe connection, Runnel knows ${safety.join(", ")}. Correct or remove any parameter like them.`
      );
    if (name === "ssl" && value !== "true")
      throw invalid("ssl only takes true. Use sslmode instead.");
    // Three names for one setting, and the last one counts.
    if (name === "sslmode") mode = value;
    if (name === "ssl") mode = "require";
    if (name === "requiressl") mode = value.startsWith("1") ? "require" : "prefer";
  }
  const last = (name: string) => query.getAll(name).at(-1) ?? "prefer";
  if (!["disable", "prefer"].includes(last("gssencmode")))
    throw invalid("Runnel can't encrypt with GSSAPI. Use sslmode instead of gssencmode.");
  const channelBinding = channelBindings.find((known) => known === last("channel_binding"));
  if (!channelBinding) throw invalid(`channel_binding takes ${channelBindings.join(", ")}.`);
  const asked = sslModes.find((known) => known === mode);
  if (!asked) throw invalid(`sslmode takes ${sslModes.join(", ")}.`);
  const sslrootcert = param("sslrootcert");
  const sslmode = sslrootcert === "system" ? "verify-full" : asked;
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
    channelBinding,
    shown: `${/[@/?\s]/.test(address) ? "unix" : address}${typed ? `:${typed}` : ""}`,
    leaks: leaksAny(uri, url.password, password, sslpassword),
  };
}
