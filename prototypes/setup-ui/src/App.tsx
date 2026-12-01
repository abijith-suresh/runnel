import { createEffect, Match, Show, Switch } from "solid-js";
import { state } from "./data";
import { Dialogs } from "./dialogs";
import { href, route } from "./router";
import { Activity } from "./screens/Activity";
import { AddConnection } from "./screens/AddConnection";
import { ConnectionView } from "./screens/ConnectionView";
import { Overview } from "./screens/Overview";
import { Settings, StoppedScreen, stopped } from "./screens/Settings";
import { Toasts } from "./ui";

export function App() {
  createEffect(
    () => state.settings.theme,
    (theme) => {
      if (theme === "system") delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = theme;
    }
  );
  const r = () => route();
  const section = () =>
    r().name === "activity" ? "activity" : r().name === "settings" ? "settings" : "connections";
  return (
    <Show when={!stopped()} fallback={<StoppedScreen />}>
      <header class="topbar">
        <a class="wordmark" href={href.overview()} aria-label="Runnel">
          <svg viewBox="0 0 28 16" width="28" height="16" aria-hidden="true">
            <path d="M1 4h8c3 0 3 8 6 8h12" />
          </svg>
          <span>runnel</span>
        </a>
        <nav class="nav" aria-label="Main">
          <a href={href.overview()} aria-current={section() === "connections" ? "page" : undefined}>
            Connections
          </a>
          <a href={href.activity()} aria-current={section() === "activity" ? "page" : undefined}>
            Activity
          </a>
          <a href={href.settings()} aria-current={section() === "settings" ? "page" : undefined}>
            Settings
          </a>
        </nav>
      </header>
      <main>
        <Switch>
          <Match when={r().name === "overview"}>
            <Overview />
          </Match>
          <Match when={r().name === "connection" && (r() as { env: string; conn: string })}>
            {(c) => <ConnectionView env={c().env} conn={c().conn} />}
          </Match>
          <Match when={r().name === "add" && (r() as { env: string | null })}>
            {(a) => <AddConnection env={a().env} />}
          </Match>
          <Match when={r().name === "activity"}>
            <Activity />
          </Match>
          <Match when={r().name === "settings"}>
            <Settings />
          </Match>
        </Switch>
      </main>
      <Dialogs />
      <Toasts />
    </Show>
  );
}
