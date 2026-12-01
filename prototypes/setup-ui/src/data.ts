// Fake, in-memory state for the prototype. Nothing here touches a server,
// the catalog or the OS keychain. Reload the page to start over.
import { createSignal, createStore } from "solid-js";

export type ProviderId = "mongodb" | "postgres" | "mysql";

export interface Database {
  name: string;
  system?: boolean;
  collections?: number;
  size?: string;
}

export interface TestResult {
  ok: boolean;
  at: number;
  ms?: number;
  version?: string;
  error?: { code: string; message: string; hint: string };
}

export interface Connection {
  id: string;
  name: string;
  provider: ProviderId;
  host: string;
  credentialSavedAt: number;
  defaultDb: string | null;
  databases: Database[] | null;
  lastTest: TestResult | null;
  lastUsedAt: number | null;
  /** Prototype only: what the fake test does for this connection. */
  fake: "ok" | "auth" | "timeout";
}

export interface Environment {
  id: string;
  name: string;
  defaultConnection: string | null;
  connections: Connection[];
}

export interface Operation {
  id: number;
  at: number;
  env: string;
  conn: string;
  db: string | null;
  op: "find" | "count" | "aggregate" | "describe" | "list" | "export" | "run" | "ls";
  target: string;
  detail: string;
  ms: number;
  result: "ok" | "truncated" | string;
}

export interface Settings {
  idlePoolMinutes: number;
  idleExitMinutes: number;
  historyLimit: number;
  theme: "system" | "light" | "dark";
}

const now = Date.now();
const min = 60_000;
const hour = 60 * min;
const day = 24 * hour;

export const T0 = now;

const seed = (): Environment[] => [
  {
    id: "env-work",
    name: "work",
    defaultConnection: "c-atlas",
    connections: [
      {
        id: "c-atlas",
        name: "atlas-main",
        provider: "mongodb",
        host: "main-cluster.x7k2p.mongodb.net",
        credentialSavedAt: now - 26 * day,
        defaultDb: "app",
        databases: [
          { name: "app", collections: 34, size: "2.4 GB" },
          { name: "identity", collections: 9, size: "310 MB" },
          { name: "admin", system: true },
          { name: "local", system: true },
        ],
        lastTest: { ok: true, at: now - 2 * hour, ms: 142, version: "MongoDB 8.0.4" },
        lastUsedAt: now - 3 * min,
        fake: "ok",
      },
    ],
  },
  {
    id: "env-personal",
    name: "personal",
    defaultConnection: "c-local",
    connections: [
      {
        id: "c-local",
        name: "local",
        provider: "mongodb",
        host: "localhost:27017",
        credentialSavedAt: now - 61 * day,
        defaultDb: "blog",
        databases: [
          { name: "blog", collections: 6, size: "18 MB" },
          { name: "scratch", collections: 12, size: "4 MB" },
          { name: "admin", system: true },
          { name: "config", system: true },
          { name: "local", system: true },
        ],
        lastTest: { ok: true, at: now - 5 * day, ms: 6, version: "MongoDB 8.0.1" },
        lastUsedAt: now - 2 * day,
        fake: "ok",
      },
      {
        id: "c-free",
        name: "cluster0",
        provider: "mongodb",
        host: "cluster0.qm3fz.mongodb.net",
        credentialSavedAt: now - 9 * day,
        defaultDb: null,
        databases: null,
        lastTest: {
          ok: false,
          at: now - 9 * day,
          error: {
            code: "AUTH_FAILED",
            message: "The server rejected the username or password.",
            hint: "Replace the credential, then test again.",
          },
        },
        lastUsedAt: null,
        fake: "auth",
      },
    ],
  },
];

const seedOps = (): Operation[] => {
  const rows: Omit<Operation, "id">[] = [
    {
      at: now - 3 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "find",
      target: "users",
      detail: "50 documents",
      ms: 38,
      result: "truncated",
    },
    {
      at: now - 4 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "aggregate",
      target: "orders",
      detail: "4 stages · 12 documents",
      ms: 211,
      result: "ok",
    },
    {
      at: now - 6 * min,
      env: "work",
      conn: "atlas-main",
      db: "identity",
      op: "count",
      target: "sessions",
      detail: "18,204",
      ms: 9,
      result: "ok",
    },
    {
      at: now - 7 * min,
      env: "work",
      conn: "atlas-main",
      db: "identity",
      op: "describe",
      target: "accounts",
      detail: "7 indexes · 41 fields sampled",
      ms: 64,
      result: "ok",
    },
    {
      at: now - 7 * min - 20_000,
      env: "work",
      conn: "atlas-main",
      db: "identity",
      op: "list",
      target: "collections",
      detail: "9 collections",
      ms: 12,
      result: "ok",
    },
    {
      at: now - 8 * min,
      env: "—",
      conn: "—",
      db: null,
      op: "ls",
      target: "catalog",
      detail: "2 environments · 3 connections",
      ms: 4,
      result: "ok",
    },
    {
      at: now - 52 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "run",
      target: "scripts/backfill-plan.js",
      detail: "timeout 60 s",
      ms: 4_210,
      result: "ok",
    },
    {
      at: now - 55 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "export",
      target: "orders",
      detail: "12,400 documents → exports/orders-2026-11.json",
      ms: 1_870,
      result: "ok",
    },
    {
      at: now - 3 * hour,
      env: "personal",
      conn: "cluster0",
      db: null,
      op: "find",
      target: "posts",
      detail: "",
      ms: 820,
      result: "AUTH_FAILED",
    },
    {
      at: now - 3 * hour - 40_000,
      env: "personal",
      conn: "—",
      db: null,
      op: "find",
      target: "posts",
      detail: "-c missing; choices: local, cluster0",
      ms: 2,
      result: "UNKNOWN_CONNECTION",
    },
    {
      at: now - 2 * day,
      env: "personal",
      conn: "local",
      db: "blog",
      op: "find",
      target: "posts",
      detail: "20 documents",
      ms: 3,
      result: "ok",
    },
  ];
  return rows.map((r, i) => ({ ...r, id: i + 1 }));
};

export const [state, setState] = createStore({
  envs: seed(),
  ops: seedOps(),
  settings: {
    idlePoolMinutes: 5,
    idleExitMinutes: 30,
    historyLimit: 500,
    theme: "system",
  } as Settings,
});

/** Prototype-only switches, shown in the floating "Prototype" panel. */
export const [proto, setProto] = createStore({
  confirmStyle: "simple" as "simple" | "typed",
  failNextTest: false,
});

export function resetData() {
  setState((s) => {
    s.envs = seed();
    s.ops = seedOps();
  });
}

export const findConn = (envName: string, connName: string) => {
  const env = state.envs.find((e) => e.name === envName);
  const conn = env?.connections.find((c) => c.name === connName);
  return env && conn ? { env, conn } : null;
};

// ---- Fake connection test -------------------------------------------------

export const TEST_STEPS = ["Resolve host", "Connect", "Authenticate", "List databases"] as const;

/** connection id → index of the step currently running */
export const [testing, setTesting] = createStore<Record<string, number>>({});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runTest(connId: string) {
  const fail = proto.failNextTest;
  if (fail) setProto((p) => void (p.failNextTest = false));
  let conn: Connection | undefined;
  for (const e of state.envs) conn ??= e.connections.find((c) => c.id === connId);
  if (!conn) return;
  const mode = fail ? "timeout" : conn.fake;
  const stopAt = mode === "auth" ? 2 : mode === "timeout" ? 1 : TEST_STEPS.length;
  for (let i = 0; i < TEST_STEPS.length; i++) {
    setTesting((t) => void (t[connId] = i));
    await wait(i === stopAt && mode === "timeout" ? 1400 : 170 + Math.random() * 120);
    if (i === stopAt) break;
  }
  setTesting((t) => void delete t[connId]);
  const result: TestResult =
    mode === "ok"
      ? {
          ok: true,
          at: Date.now(),
          ms: 90 + Math.round(Math.random() * 90),
          version: "MongoDB 8.0.4",
        }
      : mode === "auth"
        ? {
            ok: false,
            at: Date.now(),
            error: {
              code: "AUTH_FAILED",
              message: "The server rejected the username or password.",
              hint: "Replace the credential, then test again.",
            },
          }
        : {
            ok: false,
            at: Date.now(),
            error: {
              code: "UNREACHABLE",
              message: "No response from the host within 10 seconds.",
              hint: "Check the VPN or the cluster's IP access list, then test again.",
            },
          };
  setState((s) => {
    for (const e of s.envs) {
      const c = e.connections.find((x) => x.id === connId);
      if (!c) continue;
      setTestResult(c, result);
      if (result.ok && !c.databases) c.databases = discovered(c.defaultDb);
    }
  });
}

/** Writes a test result leaf by leaf, so the store keeps its existing object. */
export function setTestResult(c: Connection, r: TestResult) {
  if (!c.lastTest) {
    c.lastTest = r;
    return;
  }
  c.lastTest.ok = r.ok;
  c.lastTest.at = r.at;
  c.lastTest.ms = r.ms;
  c.lastTest.version = r.version;
  c.lastTest.error = r.error;
}

/** What a first successful test "finds" for a newly added connection. */
export function discovered(defaultDb: string | null): Database[] {
  const main = defaultDb ?? "main";
  return [
    { name: main, collections: 14, size: "220 MB" },
    { name: `${main}-archive`, collections: 3, size: "1.1 GB" },
    { name: "admin", system: true },
    { name: "local", system: true },
  ];
}

// ---- Toasts ---------------------------------------------------------------

export interface Toast {
  id: number;
  text: string;
  code?: string;
  undo?: () => void;
}
let toastId = 0;
export const [toasts, setToasts] = createSignal<Toast[]>([]);
export function toast(text: string, opts: { code?: string; undo?: () => void } = {}) {
  const id = ++toastId;
  setToasts((t) => [...t.slice(-2), { id, text, ...opts }]);
  setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200);
}

// ---- Formatting -----------------------------------------------------------

export function ago(t: number, ref = Date.now()) {
  const s = Math.max(0, Math.round((ref - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} days ago`;
}

export function clock(t: number) {
  return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function dateLabel(t: number) {
  return new Date(t).toLocaleDateString([], { day: "numeric", month: "short" });
}

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Rough, local-only reading of a pasted string, for the add form preview. */
export function inspectConnectionString(raw: string) {
  const v = raw.trim();
  if (!v) return null;
  if (!/^mongodb(\+srv)?:\/\//.test(v)) {
    return {
      ok: false as const,
      error: "A MongoDB string starts with mongodb:// or mongodb+srv://",
    };
  }
  try {
    const u = new URL(v.replace(/^mongodb(\+srv)?:/, "http:"));
    const host = u.host.split(",")[0] || "";
    if (!host) return { ok: false as const, error: "No host found after //" };
    const db = decodeURIComponent(u.pathname.replace(/^\//, "")) || null;
    const first = host.split(":")[0].split(".")[0];
    const suggested = first === "localhost" || first === "127" ? "local" : first.toLowerCase();
    return {
      ok: true as const,
      host: u.host,
      srv: v.startsWith("mongodb+srv"),
      hasUser: Boolean(u.username),
      defaultDb: db,
      suggested: suggested.replace(/[^a-z0-9-]/g, "-").slice(0, 32),
    };
  } catch {
    return { ok: false as const, error: "Couldn't read a host from this string" };
  }
}
