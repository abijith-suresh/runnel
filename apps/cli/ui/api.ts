import { toast } from "@runnel/ui";
import { createSignal } from "solid-js";
import type { Data, Operations, Reply } from "../src/protocol.ts";

export type Environment = Data<"overview">["environments"][number];
export type Connection = Environment["connections"][number];

type Phase = "pairing" | "locked" | "ready" | "stopped";
const [phase, setPhase] = createSignal<Phase>("pairing");
const [overview, setOverview] = createSignal<Data<"overview">>();

export { overview, phase };
export const environments = () => overview()?.environments ?? [];

// A reload needs a fresh link. Neither the code nor the token goes into storage.
let token = "";
let expiry: ReturnType<typeof setTimeout> | undefined;
let session = new AbortController();

export function lock(next: Phase = "locked") {
  token = "";
  clearTimeout(expiry);
  session.abort();
  latest?.abort();
  setPhase(next);
}

const changes = [
  "add",
  "connection rotate",
  "connection rename",
  "connection remove",
  "connection test",
  "environment rename",
  "environment remove",
  "settings set",
] as const;
type Browser = Pick<
  Operations,
  | (typeof changes)[number]
  | "overview"
  | "history"
  | "list"
  | "find"
  | "count"
  | "server status"
  | "server stop"
> & {
  session: { input: { code: string }; data: { token: string; expiresAt: number } };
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
    if (response.status === 401 && !lifetime.aborted) lock();
  } catch {
    reply = {
      ok: false,
      error: {
        code: "OutcomeUnknown",
        message: "No response from the server. Check before trying again.",
      },
    };
  }
  if (reply.ok && reply.warning) toast(reply.warning.message, { tone: "danger" });
  // A lost reply can still mean the change committed. Read it back, never replay it.
  if (!lifetime.aborted && !signal?.aborted && changes.some((name) => name === operation))
    await refresh();
  return reply;
}

let latest: AbortController | undefined;
export async function refresh() {
  latest?.abort();
  latest = new AbortController();
  const { signal } = latest;
  const reply = await call("overview", {}, signal);
  if (signal.aborted) return;
  if (reply.ok) setOverview(reply.data);
  else if (!session.signal.aborted) toast(reply.error.message, { tone: "danger" });
  return reply.ok;
}

export async function pair(code: string) {
  lock("pairing");
  session = new AbortController();
  const { signal } = session;
  const reply = await call("session", { code });
  if (signal.aborted) return;
  if (!reply.ok) return lock();
  token = reply.data.token;
  expiry = setTimeout(lock, reply.data.expiresAt - Date.now());
  const ready = await refresh();
  if (signal.aborted) return;
  if (ready) setPhase("ready");
  else lock();
}
