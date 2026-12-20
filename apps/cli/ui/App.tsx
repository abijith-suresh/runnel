import { AppShell, Panel, StatusDot, Toaster, Wordmark } from "@runnel/ui";
import { createEffect, Match, onCleanup, Switch } from "solid-js";
import { lock, overview, pair, phase, refresh } from "./api";
import { CopyButton } from "./copy";
import { Dialogs } from "./dialogs";
import { forgetTests, themeChoice } from "./model";
import { href, route, syncRoute } from "./router";
import { Activity, clearActivity } from "./screens/Activity";
import { AddConnection } from "./screens/AddConnection";
import { Browse, clearBrowse } from "./screens/Browse";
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
  if (code) void pair(code);
  else lock();
}
consumeLink();

export function App() {
  createEffect(
    () => themeChoice() ?? overview()?.settings.theme ?? "system",
    (theme) => document.documentElement.setAttribute("data-theme", theme)
  );
  // The first screen appears without motion; anything after it may enter (see app.css).
  createEffect(
    () => phase() === "ready",
    (ready) => {
      if (!ready) {
        clearBrowse();
        clearActivity();
        forgetTests();
        return;
      }
      requestAnimationFrame(() =>
        requestAnimationFrame(() => document.documentElement.removeAttribute("data-booting"))
      );
    }
  );
  // Each screen starts from the current catalog; agents and the terminal change it too.
  createEffect(
    () => (phase() === "ready" ? route() : null),
    (current, previous) => {
      if (current && previous) void refresh();
    }
  );
  const onHash = () => {
    if (location.hash.startsWith("#pair=")) consumeLink();
  };
  const onVisible = () => {
    if (phase() === "ready" && document.visibilityState === "visible") void refresh();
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
        <Match when={phase() === "pairing"}>
          <Pairing />
        </Match>
        <Match when={phase() === "locked" || phase() === "stopped"}>
          <Notice stopped={phase() === "stopped"} />
        </Match>
      </Switch>
      <Toaster />
    </>
  );
}

/** Exchanging the link's code. Usually instant; shown only if it takes longer than 200 ms. */
function Pairing() {
  return (
    <div class="flex min-h-dvh items-center justify-center p-4">
      <p
        role="status"
        class="flex animate-[rn-fade-in_var(--rn-duration-base)_var(--rn-ease-out)_200ms_both] items-center gap-2 text-fg-muted"
      >
        <StatusDot status="pending" />
        Opening Runnel…
      </p>
    </div>
  );
}

function Notice(props: { stopped: boolean }) {
  return (
    <div class="flex min-h-dvh items-center justify-center p-4">
      <Panel class="w-full max-w-sm rn-enter" aria-labelledby="notice-title">
        <div class="flex flex-col gap-3 p-4">
          <div class="flex flex-col gap-1">
            <h1 id="notice-title" class="text-md font-semibold">
              {props.stopped ? "Server stopped" : "Open a new link"}
            </h1>
            <p class="text-sm text-fg-muted">
              {props.stopped
                ? "Start it again from a terminal. It prints a new link."
                : "Runnel opens from a one-time link. Run this in a terminal for a new one."}
            </p>
          </div>
          <div class="flex items-center gap-1 rounded-md border border-line bg-bg py-1 pr-1 pl-3">
            <pre class="min-w-0 flex-1 font-mono text-[0.8rem] text-fg">
              <span class="text-fg-subtle select-none">$ </span>runnel ui
            </pre>
            <CopyButton text={() => "runnel ui"} label="Copy command" />
          </div>
        </div>
      </Panel>
    </div>
  );
}
