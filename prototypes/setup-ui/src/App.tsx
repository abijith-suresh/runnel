import { createEffect, Match, Show, Switch } from "solid-js";
import { state } from "./data";
import { Dialogs } from "./dialogs";
import { href, route } from "./router";
import { AddConnection } from "./screens/AddConnection";
import { ConnectionView } from "./screens/ConnectionView";
import { Overview } from "./screens/Overview";
import { currentMb, Status, StoppedScreen, stopped } from "./screens/Status";
import { ProtoPanel, Toasts } from "./ui";

export function App() {
  createEffect(
    () => state.settings.theme,
    (theme) => {
      if (theme === "system") delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = theme;
    }
  );
  const r = () => route();
  return (
    <Show when={!stopped()} fallback={<StoppedScreen />}>
      <div class="shell">
        <header class="topbar">
          <a class="wordmark" href={href.overview()} aria-label="Runnel home">
            <svg viewBox="0 0 28 16" width="28" height="16" aria-hidden="true">
              <path d="M1 4h8c3 0 3 8 6 8h12" />
              <circle cx="27" cy="12" r="0" />
            </svg>
            <span>runnel</span>
          </a>
          <nav class="nav" aria-label="Main">
            <a href={href.overview()} aria-current={r().name !== "status" ? "page" : undefined}>
              Connections
            </a>
            <a href={href.status()} aria-current={r().name === "status" ? "page" : undefined}>
              Status
            </a>
          </nav>
          <a class="server-pill" href={href.status()} title="Background server">
            <span class="status-dot" />
            <span class="server-pill-label">Server running</span>
            <span class="mono">{currentMb().toFixed(0)} MB</span>
          </a>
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
            <Match when={r().name === "status"}>
              <Status />
            </Match>
          </Switch>
        </main>
        <Dialogs />
        <Toasts />
        <ProtoPanel />
      </div>
    </Show>
  );
}
