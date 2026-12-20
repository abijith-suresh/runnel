import type { StatusKind } from "@runnel/ui";
import { createSignal, createStore, onCleanup } from "solid-js";
import type { ConnectionName, Failure, Settings } from "../src/protocol.ts";
import { type Connection, call, environments } from "./api";

export const key = (env: string, conn: string) => `${env}\u0000${conn}`;

export function findConnection(env: string, conn: string) {
  return environments()
    .find((e) => e.name === env)
    ?.connections.find((c) => c.name === conn);
}

const [tests, setTests] = createStore<Record<string, { pending?: symbol; error?: Failure }>>({});

export function forgetTests(env?: string, connection?: string) {
  setTests((t) => {
    for (const id of Object.keys(t)) {
      if (!env || (connection ? id === key(env, connection) : id.startsWith(key(env, ""))))
        delete t[id];
    }
  });
}

export const testError = (env: string, conn: string) => tests[key(env, conn)]?.error;

export function connectionStatus(env: string, connection: Connection): StatusKind {
  const test = tests[key(env, connection.name)];
  if (test?.pending) return "pending";
  if (test?.error) return "error";
  return connection.refreshedAt ? "ok" : "idle";
}

export const statusLabel: Record<StatusKind, string> = {
  ok: "OK",
  error: "Failed",
  pending: "Testing…",
  idle: "Not tested",
};

export async function runTest(target: ConnectionName, signal?: AbortSignal) {
  const id = key(target.env, target.connection);
  const pending = Symbol();
  setTests((t) => {
    t[id] = { pending, error: t[id]?.error };
  });
  const reply = await call("connection test", target, signal);
  setTests((t) => {
    // A rename, rotation or newer test can invalidate this answer.
    if (t[id]?.pending !== pending) return;
    if (signal?.aborted) delete t[id].pending;
    else if (reply.ok) delete t[id];
    else t[id] = { error: reply.error };
  });
  return reply;
}

export const providerLabel = (provider: string) => (provider === "mongodb" ? "MongoDB" : provider);

const systemDatabases = new Set(["admin", "config", "local"]);
export const userDatabases = (names: readonly string[]) =>
  names.filter((name) => !systemDatabases.has(name));

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const reserved = new Set(["__proto__", "constructor", "prototype"]);

export function nameProblem(value: string, taken: readonly string[], current?: string) {
  if (!value) return "Enter a name.";
  if (!NAME.test(value) || reserved.has(value))
    return "Use up to 64 letters, digits, dashes and underscores.";
  if (value !== current && taken.includes(value)) return `${value} is already taken.`;
  return null;
}

export function createCredentialField() {
  const [value, setValue] = createSignal("");
  const ref = (input: HTMLInputElement) => {
    onCleanup(() => {
      input.value = "";
      setValue("");
    });
  };
  return [value, setValue, ref] as const;
}

/**
 * Reads a pasted string in the browser only, to check its shape and suggest a name from the
 * first host. Nothing here is sent anywhere or kept.
 */
export function inspectConnectionString(raw: string) {
  const value = raw.trim();
  if (!value) return null;
  const match = /^mongodb(?:\+srv)?:\/\/(?:[^@/?#]*@)?([^/?#]+)/i.exec(value);
  if (!match?.[1])
    return { ok: false as const, error: "Use a mongodb:// or mongodb+srv:// string." };
  const first =
    match[1]
      .split(",")[0]
      ?.replace(/:\d+$/, "")
      .replace(/^\[|\]$/g, "") ?? "";
  if (!first) return { ok: false as const, error: "No host in this string." };
  const label = first.split(".")[0]?.toLowerCase() ?? "";
  const local = label === "localhost" || /^127\b|^::1$|^0\b/.test(first);
  const suggested = (local ? "local" : label)
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return { ok: true as const, suggested: suggested || "connection" };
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

export const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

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
export function settle(started: number) {
  const elapsed = performance.now() - started;
  const wait = elapsed < 200 ? 0 : 500 - elapsed;
  return new Promise<void>((resolve) => {
    if (wait > 0) setTimeout(resolve, wait);
    else resolve();
  });
}
