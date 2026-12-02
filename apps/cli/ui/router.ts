import { createMemo, createSignal } from "solid-js";

export type Route =
  | { name: "overview" }
  | { name: "connection"; env: string; conn: string }
  | { name: "add"; env: string | null }
  | { name: "browse" }
  | { name: "activity" }
  | { name: "settings" };

const read = () => (location.hash.startsWith("#/") ? location.hash.slice(1) : "/");
const [path, setPath] = createSignal(read());
window.addEventListener("hashchange", () => {
  if (!location.hash.startsWith("#/") && location.hash !== "") return;
  setPath(read());
  window.scrollTo(0, 0);
});

/** Re-read the address after it was changed without a hashchange event. */
export const syncRoute = () => setPath(read());

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
};

export const route = createMemo<Route>(() => {
  const [p = "/", q = ""] = path().split("?");
  const parts = p.split("/").filter(Boolean).map(decode);
  if (parts[0] === "add") return { name: "add", env: new URLSearchParams(q).get("env") };
  if (parts[0] === "browse") return { name: "browse" };
  if (parts[0] === "activity") return { name: "activity" };
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "c" && parts[1] && parts[2])
    return { name: "connection", env: parts[1], conn: parts[2] };
  return { name: "overview" };
});

export const href = {
  overview: () => "#/",
  browse: () => "#/browse",
  activity: () => "#/activity",
  settings: () => "#/settings",
  add: (env?: string) => (env ? `#/add?env=${encodeURIComponent(env)}` : "#/add"),
  conn: (env: string, conn: string) => `#/c/${encodeURIComponent(env)}/${encodeURIComponent(conn)}`,
};

export const go = (target: string) => {
  location.hash = target.replace(/^#/, "");
};
