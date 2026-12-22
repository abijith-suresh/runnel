import { createMemo, createSignal } from "solid-js";

/** Where Browse is. Each level needs the one before it. */
export type Place = { env?: string; conn?: string; db?: string; collection?: string };
export type Route =
  | { name: "connections" | "history" | "settings" }
  | { name: "browse"; place: Place };

const read = () => (location.hash.startsWith("#/") ? location.hash.slice(1) : "/");
const [path, setPath] = createSignal(read());

/** Re-read the address after it was changed without a hashchange event. */
export const syncRoute = () => setPath(read());

const screen = (value: string) => value.split("/")[1];
window.addEventListener("hashchange", () => {
  if (!location.hash.startsWith("#/") && location.hash !== "") return;
  if (screen(read()) !== screen(path())) window.scrollTo(0, 0);
  syncRoute();
});

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
};

export const route = createMemo<Route>(() => {
  const [name, env, conn, db, collection] = path().split("/").slice(1).map(decode);
  if (name === "history" || name === "settings") return { name };
  if (name === "browse") return { name, place: { env, conn, db, collection } };
  return { name: "connections" };
});

export const href = {
  connections: "#/",
  history: "#/history",
  settings: "#/settings",
  browse({ env, conn, db, collection }: Place = {}) {
    const names = [env, conn, db, collection];
    const end = names.findIndex((name) => !name);
    const place = end < 0 ? names : names.slice(0, end);
    return ["#/browse", ...place.map((name) => encodeURIComponent(name ?? ""))].join("/");
  },
};

export function go(target: string, replace = false) {
  if (!replace) location.hash = target;
  else {
    history.replaceState(null, "", target);
    syncRoute();
  }
}
