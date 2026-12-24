import { setTimeout as delay } from "node:timers/promises";
import type { ConnectionOptions } from "node:tls";
import Client from "pg/lib/client.js";
import Connection from "pg/lib/connection.js";
import { RunnelError } from "../../protocol.ts";
import { connectFailure } from "./errors.ts";
import { isBinding, watchLogin } from "./login.ts";
import { attempts } from "./tls.ts";
import type { Config } from "./uri.ts";

/**
 * A user or a database can have other defaults, and the same value would then read differently.
 * Sets only what differs, because behind PgBouncer a setting can reach someone else's session.
 */
const TEXT_FORMS = `
select pg_catalog.set_config(name, value, false)
from (values ('DateStyle', 'ISO', '^ISO'), ('IntervalStyle', 'postgres', '^postgres$'),
  ('TimeZone', 'UTC', '^((Etc/)?UTC|GMT)$'), ('bytea_output', 'hex', '^hex$'),
  ('extra_float_digits', '3', '^[123]$')) as wanted(name, value, same)
where pg_catalog.current_setting(name) !~ same`;

/**
 * The driver throws at a message that it doesn't know, such as a request for a Kerberos login. That
 * happens while a socket delivers data, where nobody else could catch it, and would end this process.
 */
function contain(connection: Connection) {
  const attach = connection.attachListeners;
  connection.attachListeners = (stream) => {
    attach.call(connection, stream);
    const [read] = stream.listeners("data").slice(-1);
    if (!read) return;
    stream.off("data", read as () => void);
    stream.on("data", (chunk) => {
      try {
        read(chunk);
      } catch (error) {
        stream.destroy(error as Error);
      }
    });
  };
}

/** Another try with or without TLS can't help when the server is sure, or when there is none. */
function final(error: { code?: string; syscall?: string; message?: string }) {
  return (
    /^(28P01|3D000|42501|53300|57P03)$/.test(error.code ?? "") ||
    error.syscall !== undefined ||
    error.message === "timeout expired"
  );
}

export async function connect(config: Config, database: string, signal: AbortSignal) {
  // The server cuts a longer name short and would open another database.
  if (database.includes("\0") || Buffer.byteLength(database) > 63)
    throw new RunnelError("InputInvalid");
  let failed: ReturnType<typeof connectFailure> | undefined;
  for (const ssl of attempts(config)) {
    const client = new Client({
      host: config.host,
      port: config.port,
      user: config.user,
      database,
      // As a function, so that the driver doesn't look an empty one up in ~/.pgpass.
      password: () => config.password,
      options: config.options,
      ssl,
      enableChannelBinding: !!ssl && config.channelBinding !== "disable",
      application_name: "runnel",
      connectionTimeoutMillis: 10000,
      keepAlive: true,
    });
    contain(client.connection);
    // Without a listener, a lost connection would end this process.
    client.on("error", () => {});
    const login = watchLogin(client, config.channelBinding === "require");
    const destroy = () => {
      client.connection.stream.destroy();
    };
    signal.addEventListener("abort", destroy, { once: true });
    try {
      signal.throwIfAborted();
      await client.connect();
      if (login.refused) throw login.refused;
      await client.query(TEXT_FORMS);
      return client;
    } catch (error) {
      destroy();
      const failure = login.refused ?? connectFailure(error, config.options, isBinding(client));
      // An answer says more than a server that can't be reached this way.
      if (!failed || failed.code === "DatabaseUnavailable") failed = failure;
      if (signal.aborted || final(error as Error)) break;
      // Whatever went wrong with a login over TLS, it's no reason to repeat it without.
      if (ssl && login.asked) break;
    } finally {
      signal.removeEventListener("abort", destroy);
    }
  }
  throw failed;
}

/** Makes a used client fit for someone else. False when that isn't possible. */
export async function reset(client: Client) {
  const timer = setTimeout(() => client.connection.stream.destroy(), 5000);
  try {
    if (client.getTransactionStatus() !== "I") await client.query("rollback");
    await client.query("discard all");
    await client.query(TEXT_FORMS);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function end(client: Client) {
  await Promise.race([client.end(), delay(1000, undefined, { ref: false })]);
  client.connection.stream.destroy();
}

type Cancellable = Pick<Client, "host" | "port" | "processID" | "secretKey"> & {
  ssl: boolean | ConnectionOptions;
};
/**
 * Asks the server to stop what a client is running, over a connection of its own. That one needs no
 * login, so it also works when the database has no connection left.
 */
export function cancel(
  { host, port, ssl, processID, secretKey }: Cancellable,
  signal?: AbortSignal
) {
  const connection = new Connection({ ssl });
  contain(connection);
  const send = () => connection.cancel(processID, secretKey);
  connection.on("error", () => {});
  connection.once("connect", () => (ssl ? connection.requestSsl() : send()));
  connection.once("sslconnect", send);
  if (host.startsWith("/")) connection.connect(`${host}/.s.PGSQL.${port}`);
  else connection.connect(port, host);
  const destroy = () => {
    connection.stream.destroy();
  };
  const timer = setTimeout(destroy, 2000);
  signal?.addEventListener("abort", destroy, { once: true });
  return new Promise<void>((resolve) =>
    connection.once("end", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", destroy);
      resolve();
    })
  );
}

/**
 * Ends a client and what it is running. A request that overtakes its statement has no effect, so
 * there is a second one. A PgBouncer that has no server free yet ignores both and would run the
 * statement later, unless the client is gone by then.
 */
export async function stop(client: Client, settled: Promise<unknown>) {
  let running = true;
  const ended = settled.then(() => {
    running = false;
  });
  for (let i = 0; i < 2 && running; i++)
    await Promise.race([ended, cancel(client).then(() => delay(250))]);
  await end(client);
}
