import type { TLSSocket } from "node:tls";
import type Client from "pg/lib/client.js";
import { signatureAlgorithmHashFromCertificate } from "pg/lib/crypto/cert-signatures.js";
import { RunnelError } from "../../protocol.ts";

const PLUS = "SCRAM-SHA-256-PLUS";

const refusal = (message: string) => new RunnelError("DatabaseUnavailable", message);
const unbound = () =>
  refusal("The database doesn't offer the channel binding that channel_binding=require asks for.");
const disorder = () =>
  refusal("The database broke the rules of a login, so Runnel stopped before answering.");
export const unusableCertificate = () =>
  refusal(
    "The database's certificate doesn't work with channel binding. Add channel_binding=disable to the connection string to connect without it."
  );

/** Postgres itself finds no hash in an Ed25519 or Ed448 certificate, where the driver names one. */
function usable(stream: TLSSocket) {
  const certificate = stream.getPeerX509Certificate();
  if (!certificate || certificate.signatureAlgorithmOid.startsWith("1.3.101.")) return false;
  try {
    const hash = signatureAlgorithmHashFromCertificate(certificate.raw);
    return /^(MD5|SHA-(1|256|384|512))$/.test(hash);
  } catch {
    return false;
  }
}

/** Whether the client is in the middle of a login with channel binding. */
export const isBinding = (client: Client) => client.saslSession?.mechanism === PLUS;

/**
 * Checks every step of a login before the driver answers it, because the driver answers whatever a
 * server asks for, in any order and as often as it likes. After a refusal nothing more leaves for
 * the server, though the driver may still take the login for a success.
 */
export function watchLogin(client: Client, required: boolean) {
  const { connection } = client;
  const login = { asked: false, refused: undefined as RunnelError | undefined };
  let step = 0;
  let entered = false;
  const refuse = (error: RunnelError) => {
    login.refused ??= error;
    connection.stream.destroy();
  };
  connection.on("authenticationSASL", ({ mechanisms }: { mechanisms: string[] }) => {
    login.asked = true;
    if (step++ !== 0) return refuse(disorder());
    const offered = client.enableChannelBinding && mechanisms.includes(PLUS);
    if (offered && usable(connection.stream as TLSSocket)) return;
    if (required) refuse(offered ? unusableCertificate() : unbound());
    // Says that Runnel can't, which a server accepts. This gives nothing away: without `require`, a
    // server could just as well ask for the password itself.
    else if (offered) client.enableChannelBinding = false;
  });
  connection.on("authenticationSASLContinue", () => {
    if (step++ !== 1) refuse(disorder());
  });
  connection.on("authenticationSASLFinal", () => {
    if (step++ !== 2) refuse(disorder());
    else if (required && !isBinding(client)) refuse(unbound());
  });
  for (const name of ["authenticationCleartextPassword", "authenticationMD5Password"])
    connection.on(name, () => {
      login.asked = true;
      if (required) refuse(unbound());
      else if (step) refuse(disorder());
    });
  connection.on("authenticationOk", () => {
    entered = true;
    if (required && step !== 3) refuse(unbound());
  });
  // The driver takes this for the end of a login, even one that never was.
  connection.once("readyForQuery", () => {
    if (!entered) refuse(disorder());
  });
  return login;
}
