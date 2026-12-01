// Fake, in-memory state for the prototype. Nothing here touches a server, the catalog or
// the OS keychain. Reload the page to start over.
import { createStore } from "solid-js";

export interface TestResult {
  ok: boolean;
  error?: { code: string; message: string };
}

export interface Connection {
  id: string;
  name: string;
  host: string;
  /** Databases found by the last successful test; null until one succeeds. */
  databases: string[] | null;
  lastTest: TestResult | null;
  /** Prototype only: what the fake test does for this connection. */
  fake: "ok" | "auth";
}

export interface Environment {
  id: string;
  name: string;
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
  result: "ok" | "truncated" | string;
}

export type Theme = "dark" | "light" | "system";

export interface Settings {
  idlePoolMinutes: number;
  idleExitMinutes: number;
  historyLimit: number;
  theme: Theme;
}

const now = Date.now();
const min = 60_000;
const hour = 60 * min;
const day = 24 * hour;

const AUTH_FAILED = {
  code: "AUTH_FAILED",
  message: "The server rejected the username or password.",
};

const seed = (): Environment[] => [
  {
    id: "env-work",
    name: "work",
    connections: [
      {
        id: "c-atlas",
        name: "atlas-main",
        host: "main-cluster.x7k2p.mongodb.net",
        databases: ["app", "identity"],
        lastTest: { ok: true },
        fake: "ok",
      },
      {
        id: "c-reports",
        name: "reports",
        host: "reports.k1d9a.mongodb.net",
        databases: ["reporting"],
        lastTest: { ok: true },
        fake: "ok",
      },
    ],
  },
  {
    id: "env-personal",
    name: "personal",
    connections: [
      {
        id: "c-local",
        name: "local",
        host: "localhost:27017",
        databases: ["blog", "scratch"],
        lastTest: { ok: true },
        fake: "ok",
      },
      {
        id: "c-free",
        name: "cluster0",
        host: "cluster0.qm3fz.mongodb.net",
        databases: null,
        lastTest: { ok: false, error: { ...AUTH_FAILED } },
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
      result: "truncated",
    },
    {
      at: now - 4 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "aggregate",
      target: "orders",
      detail: "12 documents",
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
      result: "ok",
    },
    {
      at: now - 7 * min,
      env: "work",
      conn: "atlas-main",
      db: "identity",
      op: "describe",
      target: "accounts",
      detail: "7 indexes",
      result: "ok",
    },
    {
      at: now - 8 * min,
      env: "",
      conn: "",
      db: null,
      op: "ls",
      target: "",
      detail: "4 connections",
      result: "ok",
    },
    {
      at: now - 31 * min,
      env: "work",
      conn: "reports",
      db: "reporting",
      op: "list",
      target: "",
      detail: "23 collections",
      result: "ok",
    },
    {
      at: now - 52 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "run",
      target: "scripts/backfill-plan.js",
      detail: "",
      result: "ok",
    },
    {
      at: now - 55 * min,
      env: "work",
      conn: "atlas-main",
      db: "app",
      op: "export",
      target: "orders",
      detail: "12,400 documents",
      result: "ok",
    },
    {
      at: now - 3 * hour,
      env: "personal",
      conn: "cluster0",
      db: "blog",
      op: "find",
      target: "posts",
      detail: "",
      result: "AUTH_FAILED",
    },
    {
      at: now - 2 * day,
      env: "personal",
      conn: "local",
      db: "blog",
      op: "find",
      target: "posts",
      detail: "20 documents",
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

export const findConn = (envName: string, connName: string) => {
  const env = state.envs.find((e) => e.name === envName);
  const conn = env?.connections.find((c) => c.name === connName);
  return env && conn ? { env, conn } : null;
};

export function updateConn(connId: string, fn: (c: Connection, e: Environment) => void) {
  setState((s) => {
    for (const e of s.envs) {
      const c = e.connections.find((x) => x.id === connId);
      if (c) fn(c, e);
    }
  });
}

// ---- Fake connection test -------------------------------------------------

/** Connection ids with a test in flight. */
export const [testing, setTesting] = createStore<Record<string, true>>({});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fake test. Resolves after a short, realistic delay. */
export async function fakeTest(mode: "ok" | "auth"): Promise<TestResult> {
  await wait(mode === "ok" ? 650 : 900);
  return mode === "ok" ? { ok: true } : { ok: false, error: { ...AUTH_FAILED } };
}

export async function runTest(connId: string) {
  let mode: "ok" | "auth" = "ok";
  for (const e of state.envs) {
    const c = e.connections.find((x) => x.id === connId);
    if (c) mode = c.fake;
  }
  setTesting((t) => {
    t[connId] = true;
  });
  const result = await fakeTest(mode);
  setTesting((t) => void delete t[connId]);
  updateConn(connId, (c) => applyTest(c, result));
}

/** Writes a test result leaf by leaf, so the store keeps its existing objects. */
export function applyTest(c: Connection, r: TestResult) {
  if (!c.lastTest) c.lastTest = r;
  else {
    c.lastTest.ok = r.ok;
    c.lastTest.error = r.error;
  }
  if (r.ok && !c.databases) c.databases = ["main", "main-archive"];
}

export type ConnStatus = "ok" | "error" | "pending" | "idle";

export function connStatus(c: Connection): ConnStatus {
  if (testing[c.id]) return "pending";
  if (!c.lastTest) return "idle";
  return c.lastTest.ok ? "ok" : "error";
}

export const statusLabel: Record<ConnStatus, string> = {
  ok: "OK",
  error: "Failed",
  pending: "Testing…",
  idle: "Not tested",
};

// ---- Helpers --------------------------------------------------------------

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

export function when(t: number) {
  if (now - t < 20 * hour) return timeFormat.format(t);
  return `${dateFormat.format(t)}, ${timeFormat.format(t)}`;
}

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function nameProblem(value: string, taken: string[], current?: string) {
  if (!value) return "Enter a name.";
  if (!NAME_RE.test(value)) return "Use lowercase letters, digits and dashes.";
  if (value !== current && taken.includes(value)) return `${value} is already taken.`;
  return null;
}

/** Local-only reading of a pasted string, used to suggest a name and show the host. */
export function inspectConnectionString(raw: string) {
  const v = raw.trim();
  if (!v) return null;
  if (!/^mongodb(\+srv)?:\/\//.test(v)) {
    return { ok: false as const, error: "Expected mongodb:// or mongodb+srv://" };
  }
  try {
    const u = new URL(v.replace(/^mongodb(\+srv)?:/, "http:"));
    if (!u.host) return { ok: false as const, error: "No host in this string." };
    const first = (u.host.split(",")[0] ?? "").split(":")[0]?.split(".")[0]?.toLowerCase() ?? "";
    const suggested = first === "localhost" || first === "127" ? "local" : first;
    return {
      ok: true as const,
      host: u.host,
      suggested: suggested.replace(/[^a-z0-9-]/g, "-").slice(0, 32),
    };
  } catch {
    return { ok: false as const, error: "No host in this string." };
  }
}
