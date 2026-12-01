import { createEffect, Match, Show, Switch } from "solid-js";
import { state } from "./data";
import { Dialogs } from "./dialogs";
import { AppShell, Toaster, Wordmark } from "./kit";
import { href, route } from "./router";
import { Activity } from "./screens/Activity";
import { AddConnection } from "./screens/AddConnection";
import { ConnectionView } from "./screens/ConnectionView";
import { Overview } from "./screens/Overview";
import { Settings, StoppedScreen, stopped } from "./screens/Settings";

export function App() {
  createEffect(
    () => state.settings.theme,
    (theme) => document.documentElement.setAttribute("data-theme", theme)
  );
  const r = () => route();
  const section = () =>
    r().name === "activity" || r().name === "settings" ? r().name : "connections";
  return (
    <Show when={!stopped()} fallback={<StoppedScreen />}>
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
      </AppShell>
      <Dialogs />
      <Toaster />
    </Show>
  );
}
