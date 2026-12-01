import { createMemo, createSignal } from "solid-js";

export type Route =
  | { name: "overview" }
  | { name: "connection"; env: string; conn: string }
  | { name: "add"; env: string | null }
  | { name: "activity" }
  | { name: "settings" };

const read = () => location.hash.replace(/^#/, "") || "/";
const [path, setPath] = createSignal(read());
window.addEventListener("hashchange", () => {
  setPath(read());
  window.scrollTo(0, 0);
});

export const route = createMemo<Route>(() => {
  const [p, q = ""] = path().split("?");
  const parts = p.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "add") return { name: "add", env: new URLSearchParams(q).get("env") };
  if (parts[0] === "activity") return { name: "activity" };
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "c" && parts[1] && parts[2]) {
    return { name: "connection", env: parts[1], conn: parts[2] };
  }
  return { name: "overview" };
});

export const href = {
  overview: () => "#/",
  activity: () => "#/activity",
  settings: () => "#/settings",
  add: (env?: string) => (env ? `#/add?env=${encodeURIComponent(env)}` : "#/add"),
  conn: (env: string, conn: string) => `#/c/${encodeURIComponent(env)}/${encodeURIComponent(conn)}`,
};

export const go = (h: string) => {
  location.hash = h.replace(/^#/, "");
};
