import type { DatabaseError } from "pg";
import { RunnelError } from "../../protocol.ts";
import { type Leaks, rejected } from "../sql/errors.ts";
import { unusableCertificate } from "./login.ts";

/** A `DatabaseError` is what the server says. Everything else comes from the driver or the socket. */
type Failure = Partial<DatabaseError> & Error;

const full = () =>
  new RunnelError("DatabaseUnavailable", "The database has no free connection. Try again shortly.");

/** What kept us from connecting. None of it is the database's own text, which can name the user. */
export function connectFailure(
  error: unknown,
  options: string | undefined,
  binding: boolean
): RunnelError {
  if (error instanceof RunnelError) return error;
  const { code = "", message = "", severity } = error as Failure;
  if (code === "3D000" || /no such database/.test(message))
    return new RunnelError("DatabaseNotFound");
  if (code === "42501")
    return new RunnelError(
      "PermissionDenied",
      "The database user does not have permission to connect to this database."
    );
  if (binding && code === "XX000") return unusableCertificate();
  if (code === "28000" && (binding || /channel binding/.test(message)))
    return new RunnelError(
      "DatabaseUnavailable",
      "Channel binding failed: the encrypted connection doesn't end at the database. An attacker can cause this, and so can a proxy. If you trust what is in between, add channel_binding=disable to the connection string."
    );
  if (code === "28000")
    return new RunnelError(
      "AuthenticationFailed",
      "The database refused this login. It can limit which users, addresses and encryption it accepts."
    );
  // PgBouncer says 08P01 for a wrong password, and the driver has no code for a missing one.
  if (code === "28P01" || /^SASL|authentication failed/.test(message))
    return new RunnelError("AuthenticationFailed");
  if (code.startsWith("53")) return full();
  if (/authenticationOk message type/.test(message))
    return new RunnelError(
      "AuthenticationFailed",
      "The database asks for a kind of login that Runnel doesn't have, such as Kerberos."
    );
  if (/support SSL/.test(message))
    return new RunnelError(
      "DatabaseUnavailable",
      "The database doesn't offer the encrypted connection that sslmode asks for."
    );
  if (/CERT|UNABLE_TO/.test(code))
    return new RunnelError(
      "DatabaseUnavailable",
      "The database's certificate doesn't pass the check that sslmode asks for."
    );
  if (!severity) return new RunnelError("DatabaseUnavailable");
  // PgBouncer has its own words for a setting it doesn't pass on.
  if (options && (/^(22|42)/.test(code) || /startup parameter/.test(message)))
    return new RunnelError(
      "ConnectionInvalid",
      "The database refuses the options in the connection string."
    );
  return new RunnelError(
    "DatabaseUnavailable",
    "The database answered, but it isn't accepting this connection."
  );
}

/** What went wrong with a statement. */
export function failure(error: unknown, sql: string, leaks: Leaks): RunnelError {
  if (error instanceof RunnelError) return error;
  const { code = "", severity, message, detail, hint, position } = error as Failure;
  if (!severity || /^(08(?!P01)|57P)/.test(code)) return new RunnelError("DatabaseUnavailable");
  if (code === "42501") return new RunnelError("PermissionDenied");
  if (code === "25006")
    return new RunnelError("PermissionDenied", "The database only allows reading here.");
  if (code === "57014") return new RunnelError("DatabaseTimedOut");
  if (code === "3D000") return new RunnelError("DatabaseNotFound");
  if (code.startsWith("40"))
    return new RunnelError(
      "DatabaseFailed",
      "The statement clashed with someone else's and was undone. Run it again."
    );
  if (code === "53300") return full();
  // XXUUU is how CockroachDB says that it doesn't have something.
  if (/^(53|58|XX(?!UUU))/.test(code)) return new RunnelError("DatabaseFailed");
  const constraint = code.startsWith("23");
  return rejected(
    constraint ? "ConstraintViolated" : "QueryInvalid",
    {
      message,
      hint,
      position: Number(position) || undefined,
      sql,
      // Elsewhere the detail can hold a whole row. For these it is about the SQL and the schema.
      detail: /^(0A|2B|42)/.test(code) ? detail : undefined,
    },
    leaks
  );
}
