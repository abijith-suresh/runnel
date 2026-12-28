import { toast } from "@runnel/ui";
import { createSignal } from "solid-js";
import { type Data, ERRORS, type Operations, type Reply } from "../src/protocol.ts";

export type Environment = Data<"overview">["environments"][number];
export type Connection = Environment["connections"][number];

type Phase = "pairing" | "locked" | "ready" | "stopped";
const [phase, setPhase] = createSignal<Phase>("pairing");
const [overview, setOverview] = createSignal<Data<"overview">>();

export { overview, phase };
export const environments = () => overview()?.environments ?? [];
export const connectionNames = (env: string) =>
  environments()
    .find((e) => e.name === env)
    ?.connections.map((c) => c.name) ?? [];

// Shared by every tab of this browser. The server forgets it when it stops.
const KEY = "runnel-session";
let token = "";
let session = new AbortController();

const stored = () => {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};
function keep(next: string) {
  try {
    if (next) localStorage.setItem(KEY, next);
    // Another tab may have paired again since.
    else if (stored() === token) localStorage.removeItem(KEY);
  } catch {}
  token = next;
}

function end(next: Phase) {
  session.abort();
  latest?.abort();
  setPhase(next);
}

const changes = [
  "connection add",
  "connection replace",
  "connection rename",
  "connection remove",
  "databases",
  "environment rename",
  "environment remove",
  "config set",
] as const;
type Browser = Pick<
  Operations,
  (typeof changes)[number] | "overview" | "history" | "collections" | "find" | "count"
> & {
  session: { input: { code: string }; data: { token: string } };
};

export async function call<Name extends keyof Browser>(
  operation: Name,
  input: Browser[Name]["input"],
  signal?: AbortSignal
): Promise<Reply<Browser[Name]["data"]>> {
  const lifetime = session.signal;
  let reply: Reply<Browser[Name]["data"]>;
  try {
    const response = await fetch(`/api/${operation.replaceAll(" ", "/")}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(input),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([lifetime, signal]) : lifetime,
    });
    reply = await response.json();
    if (response.status === 401 && operation !== "session" && !lifetime.aborted) {
      keep("");
      end("locked");
    }
  } catch {
    reply = { ok: false, error: { code: "OutcomeUnknown", message: ERRORS.OutcomeUnknown } };
  }
  if (reply.ok && reply.warning) toast(reply.warning.message, { tone: "danger" });
  // A lost or cancelled reply can still mean the change committed. Read it back, never replay it.
  if (!lifetime.aborted && changes.some((name) => name === operation)) await refresh();
  return reply;
}

let latest: AbortController | undefined;
let reading: Promise<boolean | undefined>;
/**
 * A newer read replaces an older one, which then waits for it: a change is only done once the
 * page shows it. `quiet` is for the background, where the same failure would keep coming back.
 */
export function refresh(quiet = false) {
  reading = read(quiet);
  return reading;
}
async function read(quiet: boolean) {
  latest?.abort();
  const mine = new AbortController();
  latest = mine;
  const { signal } = mine;
  let reply = await call("overview", {}, signal);
  if (!signal.aborted && !reply.ok && reply.error.code === "OutcomeUnknown")
    reply = await call("overview", {}, signal);
  if (signal.aborted) return latest === mine ? undefined : reading;
  if (reply.ok) setOverview(reply.data);
  else if (reply.error.code === "OutcomeUnknown" || reply.error.code === "ServerStopping")
    end("stopped");
  else if (!quiet) toast(reply.error.message, { tone: "danger" });
  return reply.ok;
}

/** Opens with a link's code, or with the session this browser already has. */
export async function open(code?: string | null) {
  end("pairing");
  session = new AbortController();
  const { signal } = session;
  token = stored();
  if (code) {
    const reply = await call("session", { code });
    if (signal.aborted) return;
    if (reply.ok) keep(reply.data.token);
  }
  if (!token) return end("locked");
  const ready = await refresh();
  if (signal.aborted) return;
  if (ready) setPhase("ready");
  else end("locked");
}
