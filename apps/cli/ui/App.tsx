import { AppShell, Panel, Toaster, Wordmark } from "@runnel/ui";
import { createEffect, Match, onCleanup, Switch } from "solid-js";
import { data, lock, pair, phase, refresh } from "./api";
import { Dialogs } from "./dialogs";
import { href, route, syncRoute } from "./router";
import { Activity } from "./screens/Activity";
import { AddConnection } from "./screens/AddConnection";
import { Browse } from "./screens/Browse";
import { ConnectionView } from "./screens/ConnectionView";
import { Overview } from "./screens/Overview";
import { Settings } from "./screens/Settings";

/**
 * Take the one-time code out of the address bar before anything else can read it. Without
 * one (a reload, or the bare address) there is no session to resume.
 */
function consumeLink() {
  const code = new URLSearchParams(location.hash.slice(1)).get("pair");
  history.replaceState(null, "", location.pathname);
  syncRoute();
  if (code && /^[a-f0-9]{64}$/.test(code)) void pair(code);
  else lock();
}
consumeLink();

export function App() {
  createEffect(
    () => data.config?.settings.theme ?? "system",
    (theme) => document.documentElement.setAttribute("data-theme", theme)
  );
  // Each screen starts from the current catalog; agents and the terminal change it too.
  createEffect(
    () => (phase() === "ready" ? route() : null),
    (current) => {
      if (current) void refresh().catch(() => undefined);
    }
  );
  const onHash = () => {
    if (location.hash.startsWith("#pair=")) consumeLink();
  };
  const onVisible = () => {
    if (phase() === "ready" && document.visibilityState === "visible")
      void refresh().catch(() => undefined);
  };
  window.addEventListener("hashchange", onHash);
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("pagehide", () => lock());
  onCleanup(() => {
    window.removeEventListener("hashchange", onHash);
    document.removeEventListener("visibilitychange", onVisible);
  });
  const section = () => {
    const name = route().name;
    return name === "browse" || name === "activity" || name === "settings" ? name : "connections";
  };
  return (
    <>
      <Switch>
        <Match when={phase() === "ready"}>
          <AppShell
            brand={<Wordmark href={href.overview()} />}
            nav={[
              {
                href: href.overview(),
                label: "Connections",
                icon: "database",
                current: section() === "connections",
              },
              {
                href: href.browse(),
                label: "Browse",
                icon: "search",
                current: section() === "browse",
              },
              {
                href: href.activity(),
                label: "Activity",
                icon: "activity",
                current: section() === "activity",
              },
              {
                href: href.settings(),
                label: "Settings",
                icon: "settings",
                current: section() === "settings",
              },
            ]}
          >
            <Switch>
              <Match when={route().name === "overview"}>
                <Overview />
              </Match>
              <Match
                when={(() => {
                  const r = route();
                  return r.name === "connection" ? r : false;
                })()}
              >
                {(r) => <ConnectionView env={r().env} conn={r().conn} />}
              </Match>
              <Match
                when={(() => {
                  const r = route();
                  return r.name === "add" ? r : false;
                })()}
              >
                {(r) => <AddConnection env={r().env} />}
              </Match>
              <Match when={route().name === "browse"}>
                <Browse />
              </Match>
              <Match when={route().name === "activity"}>
                <Activity />
              </Match>
              <Match when={route().name === "settings"}>
                <Settings />
              </Match>
            </Switch>
          </AppShell>
          <Dialogs />
        </Match>
        <Match when={phase() === "locked" || phase() === "stopped"}>
          <Notice title={phase() === "stopped" ? "Server stopped" : "Open a new link"} />
        </Match>
      </Switch>
      <Toaster />
    </>
  );
}

function Notice(props: { title: string }) {
  return (
    <div class="flex min-h-dvh items-center justify-center p-4">
      <Panel class="w-full max-w-sm" aria-labelledby="notice-title">
        <div class="flex flex-col gap-3 p-4">
          <h1 id="notice-title" class="text-md font-semibold">
            {props.title}
          </h1>
          <pre class="rounded-md border border-line bg-bg px-3 py-2 font-mono text-[0.8rem] text-fg">
            <span class="text-fg-subtle select-none">$ </span>runnel ui
          </pre>
        </div>
      </Panel>
    </div>
  );
}
