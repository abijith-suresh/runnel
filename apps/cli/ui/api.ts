// The only module that talks to the server. The session token lives in this closure and
// nowhere else: no cookie, no storage. A reload needs a fresh link from `runnel ui`.
import { createSignal, createStore } from "solid-js";

export type Theme = "system" | "dark" | "light";
export type ConnectionStatus =
  | { state: "ok" }
  | { state: "untested" }
  | { state: "failed"; error: { code: string; message: string } };
export interface Connection {
  name: string;
  provider: string;
  host: string | null;
  knownDatabases: string[];
  status: ConnectionStatus;
}
export interface Environment {
  name: string;
  connections: Connection[];
}
export interface Settings {
  idleTimeoutMs: number;
  poolIdleTimeoutMs: number;
  historyLimit: number;
  theme: Theme;
}
export interface Configuration {
  revision: string;
  settings: Settings;
  environments: Environment[];
}
export interface ServerStatus {
  running: boolean;
  rssBytes?: number;
}
export interface ActivityEntry {
  timestamp: string;
  durationMs: number;
  operation: string;
  targets: { env?: string; connection?: string };
  outcome: { status: "success" } | { status: "error"; code: string };
}

export class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type Phase = "pairing" | "locked" | "ready" | "stopped";
export const [phase, setPhase] = createSignal<Phase>("pairing");
export const [data, setData] = createStore({
  config: null as Configuration | null,
  status: null as ServerStatus | null,
  activity: null as ActivityEntry[] | null,
});

let token = "";
let expiry: ReturnType<typeof setTimeout> | undefined;
const pending = new Set<AbortController>();

export function lock(next: Phase = "locked") {
  token = "";
  clearTimeout(expiry);
  for (const controller of pending) controller.abort();
  pending.clear();
  setPhase(next);
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  pending.add(controller);
  let response: Response;
  try {
    response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    throw new ApiError(
      "OperationOutcomeUnknown",
      "No response from the server. Check the list before trying again."
    );
  } finally {
    pending.delete(controller);
  }
  const result = (await response.json().catch(() => ({}))) as T & {
    ok?: boolean;
    error?: { code?: string; message?: string };
  };
  if (!response.ok || result.ok === false) {
    if (response.status === 401 && token) lock();
    throw new ApiError(
      result.error?.code ?? "ManagementUnavailable",
      result.error?.message ?? "The server could not complete this request."
    );
  }
  return result;
}

/** Exchange the one-time code from the link for an in-memory session. */
export async function pair(code: string) {
  lock("pairing");
  try {
    const session = await request<{ token: string; expiresAt: number }>("/api/session", { code });
    token = session.token;
    expiry = setTimeout(lock, Math.max(0, session.expiresAt - Date.now()));
    await refresh();
    setPhase("ready");
  } catch {
    lock();
  }
}

export async function refresh() {
  const config = await request<Configuration>("/api/configuration");
  setData((d) => {
    d.config = config;
  });
  return config;
}

export async function refreshStatus() {
  const status = await request<ServerStatus>("/api/status");
  setData((d) => {
    d.status = status;
  });
}

export async function refreshActivity() {
  const { entries } = await request<{ entries: ActivityEntry[] }>("/api/activity");
  setData((d) => {
    d.activity = entries;
  });
}

type Target = { env: string; connection: string };

export type BrowseInput =
  | ({ action: "databases" } & Target)
  | ({ action: "collections"; db: string } & Target)
  | ({
      action: "find";
      db: string;
      collection: string;
      filter: string;
      sort?: string;
      limit: number;
      skip: number;
    } & Target)
  | ({ action: "count"; db: string; collection: string; filter: string } & Target);
export interface FindResult {
  documents: Record<string, unknown>[];
  truncated: boolean;
  truncationReason?: "documents" | "bytes";
  limits: { documents: number; bytes: number };
}
export interface BrowseResults {
  databases: { databases: string[]; truncated: boolean };
  collections: { collections: { name: string; type: string }[]; truncated: boolean };
  find: FindResult;
  count: { count: string };
}

/** Read-only provider operations. They change nothing, so they skip the change queue. */
export async function browse<A extends BrowseInput["action"]>(
  input: Extract<BrowseInput, { action: A }>
): Promise<BrowseResults[A]> {
  const { data } = await request<{ data: BrowseResults[A] }>("/api/browse", input);
  return data;
}
export type Operation =
  | ({ action: "registerConnection"; uri: string } & Target)
  | ({ action: "renameConnection"; name: string } & Target)
  | { action: "renameEnvironment"; env: string; name: string }
  | ({ action: "removeConnection" } & Target)
  | { action: "removeEnvironment"; env: string }
  | ({ action: "replaceCredential"; uri: string } & Target)
  | ({ action: "test" } & Target)
  | { action: "settings"; patch: Partial<Settings> }
  | { action: "stopServer" };

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs one operation. Changes go one at a time and carry the revision they were made against,
 * so a stale page is refused instead of overwriting. The list is reloaded afterwards, success
 * or not; nothing is retried automatically. Tests change no catalog entry and skip the line.
 */
export function operate<T = unknown>(input: Operation): Promise<T> {
  const run = async () => {
    const stamped =
      input.action === "test" || input.action === "stopServer"
        ? input
        : { ...input, revision: data.config?.revision ?? "" };
    try {
      const { result } = await request<{ result: T }>("/api/operation", stamped);
      return result;
    } finally {
      if (input.action !== "stopServer" && token) await refresh().catch(() => undefined);
    }
  };
  if (input.action === "test") return run();
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
