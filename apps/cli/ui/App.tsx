import { AppShell, Panel, Toaster, Wordmark } from "@runnel/ui";
import { createEffect, createMemo, createSignal, Match, onCleanup, Switch } from "solid-js";
import { open, overview, phase, refresh } from "./api";
import { CopyButton } from "./copy";
import { Dialogs } from "./dialogs";
import { findConnection, forgetChecks, themeChoice } from "./model";
import { href, type Place, route, syncRoute } from "./router";
import { Browse } from "./screens/Browse";
import { Connections } from "./screens/Connections";
import { History } from "./screens/History";
import { Settings } from "./screens/Settings";

/** Take the one-time code out of the address bar before anything else can read it. */
function consumeLink() {
  const code = new URLSearchParams(location.hash.slice(1)).get("pair");
  if (code) history.replaceState(null, "", location.pathname);
  syncRoute();
  void open(code);
}
consumeLink();

export function App() {
  createEffect(
    // The server sets the theme of the page it serves, so there is nothing to do before that.
    () => themeChoice() ?? overview()?.settings.theme,
    (theme) => {
      if (theme) document.documentElement.setAttribute("data-theme", theme);
    }
  );
  // The first screen appears without motion; anything after it may enter (see app.css).
  createEffect(
    () => phase() === "ready",
    (ready) => {
      if (!ready) {
        forgetChecks();
        return;
      }
      requestAnimationFrame(() =>
        requestAnimationFrame(() => document.documentElement.removeAttribute("data-booting"))
      );
    }
  );
  // Each screen starts from the current catalog; agents and the terminal change it too.
  createEffect(
    () => (phase() === "ready" ? route().name : null),
    (current, previous) => {
      if (current && previous) void refresh();
    }
  );
  const onHash = () => {
    if (location.hash.startsWith("#pair=")) consumeLink();
  };
  const onVisible = () => {
    if (phase() === "ready" && document.visibilityState === "visible") void refresh(true);
  };
  window.addEventListener("hashchange", onHash);
  document.addEventListener("visibilitychange", onVisible);
  // A visible tab also keeps Runnel running; a hidden one asks for nothing.
  const timer = setInterval(onVisible, 5000);
  onCleanup(() => {
    clearInterval(timer);
    window.removeEventListener("hashchange", onHash);
    document.removeEventListener("visibilitychange", onVisible);
  });
  // Browse in the sidebar leads back to where it was left.
  const [left, setLeft] = createSignal<Place>({});
  const place = createMemo(() => {
    const current = route();
    return current.name === "browse" ? current.place : null;
  });
  createEffect(place, (current) => {
    if (current) setLeft(current);
  });
  const browse = () =>
    href.browse(findConnection(left().env, left().conn) ? left() : (place() ?? {}));
  return (
    <>
      <Switch>
        <Match when={phase() === "ready"}>
          <AppShell
            brand={<Wordmark href={href.connections} />}
            nav={[
              {
                href: href.connections,
                label: "Connections",
                icon: "database",
                current: route().name === "connections",
              },
              { href: browse(), label: "Browse", icon: "search", current: !!place() },
              {
                href: href.history,
                label: "History",
                icon: "history",
                current: route().name === "history",
              },
              {
                href: href.settings,
                label: "Settings",
                icon: "settings",
                current: route().name === "settings",
              },
            ]}
            footer={`Runnel ${overview()?.version}`}
          >
            <Switch fallback={<Connections />}>
              <Match when={place()}>{(current) => <Browse place={current()} />}</Match>
              <Match when={route().name === "history"}>
                <History />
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
      <p role="status" class="text-fg-muted rn-late">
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
              {props.stopped ? "Runnel stopped" : "Open a new link"}
            </h1>
            <p class="text-sm text-fg-muted">
              {props.stopped
                ? "Run this in a terminal to open it again."
                : "Runnel opens from a private link. Run this in a terminal for a new one."}
            </p>
          </div>
          <div class="flex items-center gap-1 rounded-md border border-line bg-bg py-1 pr-1 pl-3">
            <pre class="min-w-0 flex-1 font-mono text-mono text-fg">
              <span class="text-fg-subtle select-none">$ </span>runnel ui
            </pre>
            <CopyButton text={() => "runnel ui"} label="Copy command" />
          </div>
        </div>
      </Panel>
    </div>
  );
}
