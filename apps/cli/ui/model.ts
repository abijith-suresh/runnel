import { createSignal, onCleanup } from "solid-js";
import {
  databaseChoices,
  ERRORS,
  type Failure,
  type Reply,
  recognize,
  type Settings,
} from "../src/protocol.ts";
import { type Connection, call, environments } from "./api";

export function findConnection(env?: string, conn?: string) {
  return environments()
    .find((e) => e.name === env)
    ?.connections.find((c) => c.name === conn);
}

/**
 * Connections are checked in the background. A check lists the databases, which the server
 * stores, so all that is kept here is when it ran and what went wrong.
 */
const RECENT_MS = 5 * 60_000;
const checked = new Map<string, { at: number; failed: boolean }>();
const [failures, setFailures] = createSignal<Record<string, Failure>>({});
// The host is part of the key: a new one means the connection string was replaced.
const key = (env: string, { name, host }: Connection) => [env, name, host].join("\0");

export const checkFailure = (env: string, connection: Connection): Failure | undefined =>
  failures()[key(env, connection)];

export function forgetChecks(env?: string, conn?: string) {
  const prefix = [env, conn, ""].filter((name) => name !== undefined).join("\0");
  const gone = (id: string) => id.startsWith(prefix);
  for (const id of checked.keys()) if (gone(id)) checked.delete(id);
  setFailures((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !gone(id))));
}

let free = 4;
const waiting: (() => void)[] = [];
async function takeTurn<T>(run: () => Promise<T>) {
  if (free) free--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
}

/**
 * Checks a connection that never was ("new"), one last checked a while ago too ("stale"), or one
 * whose last check failed as well ("retry").
 */
export async function check(env: string, connection: Connection, which: "new" | "stale" | "retry") {
  const id = key(env, connection);
  const last = checked.get(id);
  const recent = last && Date.now() - last.at < RECENT_MS;
  if (last && (which === "new" || (recent && !(which === "retry" && last.failed)))) return;
  const current = { at: Date.now(), failed: false };
  checked.set(id, current);
  const reply = await takeTurn(() => call("databases", { env, connection: connection.name }));
  // A rename, removal or replacement can make this answer about something else.
  if (checked.get(id) !== current) return;
  current.failed = !reply.ok;
  setFailures(({ [id]: _, ...others }) => (reply.ok ? others : { ...others, [id]: reply.error }));
}

export const userDatabases = (connection?: Connection) =>
  connection ? databaseChoices(connection.provider, connection.databases ?? []) : [];

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const reserved = new Set(["__proto__", "constructor", "prototype"]);

export function nameProblem(value: string, taken: readonly string[]) {
  if (!value) return "Enter a name.";
  if (!NAME.test(value) || reserved.has(value))
    return "Use up to 64 letters, digits, dashes and underscores.";
  return taken.includes(value) && ERRORS.NameTaken;
}

const HOST = /^(?:\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/i;

/**
 * Reads a pasted connection string in the browser only, to check its shape and suggest a name
 * from the first host. Nothing here is sent anywhere or kept. A half-typed or malformed string
 * can have the password where the host belongs, so only a plain host is suggested.
 */
export function inspectConnectionString(raw: string): { suggested?: string; error?: string } {
  const value = raw.trim();
  if (!value) return { error: "Paste a connection string." };
  if (!recognize(value)) return { error: ERRORS.ConnectionInvalid };
  // Only a string that starts with a scheme has its host here. Others can hold "://" in a password.
  const [, hosts, rest] = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#]+)(.*)/i.exec(value) ?? [];
  const host = hosts?.split(",")[0];
  if (!host || !HOST.test(host) || rest?.includes("@")) return {};
  const first = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  const label = first.split(".")[0]?.toLowerCase() ?? "";
  const local = label === "localhost" || /^127\b|^::1$|^0\b/.test(first);
  const suggested = (local ? "local" : label)
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return { suggested: suggested || "connection" };
}

/** The suggestion, or the first free name-2, name-3, … in that environment. */
export function freeName(base: string, taken: readonly string[]) {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

export function when(iso: string) {
  const at = new Date(iso).getTime();
  return Date.now() - at < 20 * 3600_000
    ? time.format(at)
    : `${date.format(at)}, ${time.format(at)}`;
}

export function duration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** A theme picked in Settings, applied before the server confirms it. */
export const [themeChoice, setThemeChoice] = createSignal<Settings["theme"] | null>(null);

/**
 * A stagger step for `rn-enter`, as literal class names so Tailwind generates them. The delay
 * stops growing after 6 steps (MOTION.md), so later items share the last step. `--rn-i`
 * inherits, so a step on a row also times the cells inside it.
 */
const steps = [
  "[--rn-i:0]",
  "[--rn-i:1]",
  "[--rn-i:2]",
  "[--rn-i:3]",
  "[--rn-i:4]",
  "[--rn-i:5]",
  "[--rn-i:6]",
] as const;
export const step = (index = 0) => steps[Math.min(Math.max(0, index), 6)];
/** `rn-enter` at a stagger step. Step 0 also stops a parent's step from delaying it. */
export const enter = (index = 0) => `rn-enter ${step(index)}`;

/**
 * When loaded content may replace its skeleton. `rn-skeleton` shows only after 200 ms, so a
 * faster load replaces it at once; once it has shown, it stays up for at least 300 ms so it
 * never flickers (MOTION.md, Loading and pending).
 */
function settle(started: number) {
  const elapsed = performance.now() - started;
  const wait = elapsed < 200 ? 0 : 500 - elapsed;
  return new Promise<void>((resolve) => {
    if (wait > 0) setTimeout(resolve, wait);
    else resolve();
  });
}

/** Something read from Runnel. A newer read, or leaving the screen, drops an older one. */
export function createRead<T>() {
  const [answer, setAnswer] = createSignal<{ data?: T; error?: Failure }>({});
  const [busy, setBusy] = createSignal(false);
  let current: AbortController | undefined;
  onCleanup(() => current?.abort());
  return {
    data: () => answer().data,
    error: () => answer().error,
    busy,
    set(data?: T) {
      current?.abort();
      setBusy(false);
      setAnswer({ data });
    },
    /** The last answer stays until the next one is here. */
    async read(work: (signal: AbortSignal) => Promise<Reply<T>>) {
      current?.abort();
      current = new AbortController();
      const { signal } = current;
      const started = performance.now();
      const first = answer().data === undefined;
      setBusy(true);
      const reply = await work(signal);
      if (first) await settle(started);
      if (signal.aborted) return;
      setBusy(false);
      setAnswer(reply.ok ? { data: reply.data } : { error: reply.error });
    },
  };
}

/** One change from a dialog. Closing the dialog cancels it. */
export function createChange() {
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<Failure | null>(null);
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => controller.abort());
  return {
    busy,
    failed,
    clear: () => setFailed(null),
    async run(change: (signal: AbortSignal) => Promise<Reply<unknown>>) {
      if (busy()) return false;
      setBusy(true);
      setFailed(null);
      const reply = await change(signal);
      if (signal.aborted) return false;
      setBusy(false);
      if (!reply.ok) setFailed(reply.error);
      return reply.ok;
    },
  };
}
