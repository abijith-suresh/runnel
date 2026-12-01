import { createSignal, Show } from "solid-js";
import { type Settings as S, setState, state, type Theme } from "../data";
import { Button, Page, PageHeader, Panel, PanelRow, SegmentedControl, TextField } from "../kit";

export const [stopped, setStopped] = createSignal(false);

type NumKey = "idlePoolMinutes" | "idleExitMinutes" | "historyLimit";

function NumberSetting(props: { field: NumKey; label: string; unit: string; min: number }) {
  return (
    <PanelRow>
      <span id={`label-${props.field}`}>{props.label}</span>
      <TextField
        aria-label={props.label}
        type="number"
        min={props.min}
        mono
        class="w-32"
        suffix={props.unit}
        defaultValue={String(state.settings[props.field])}
        onChange={(raw) => {
          const v = Number(raw);
          if (Number.isFinite(v) && v >= props.min) {
            setState((s) => {
              s.settings[props.field] = v;
            });
          }
        }}
      />
    </PanelRow>
  );
}

export function Settings() {
  const [confirm, setConfirm] = createSignal(false);
  return (
    <Page>
      <PageHeader title="Settings" />
      <Panel class="max-w-2xl" aria-label="Settings">
        <NumberSetting field="idlePoolMinutes" label="Close idle pools after" unit="min" min={1} />
        <NumberSetting
          field="idleExitMinutes"
          label="Stop server when idle for"
          unit="min"
          min={1}
        />
        <NumberSetting field="historyLimit" label="History size" unit="ops" min={10} />
        <PanelRow>
          <span>Theme</span>
          <SegmentedControl
            aria-label="Theme"
            value={state.settings.theme}
            onChange={(t) =>
              setState((s) => {
                s.settings.theme = t as Theme;
              })
            }
            options={(["dark", "light", "system"] as S["theme"][]).map((t) => ({
              value: t,
              label: t[0]?.toUpperCase() + t.slice(1),
            }))}
          />
        </PanelRow>
        <PanelRow>
          <span>Server</span>
          <Show
            when={confirm()}
            fallback={
              <Button size="sm" onClick={() => setConfirm(true)}>
                Stop server
              </Button>
            }
          >
            <span class="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="danger" onClick={() => setStopped(true)}>
                Stop
              </Button>
            </span>
          </Show>
        </PanelRow>
      </Panel>
    </Page>
  );
}

export function StoppedScreen() {
  return (
    <div class="flex min-h-dvh items-center justify-center p-4">
      <Panel class="w-full max-w-sm" aria-labelledby="stopped-title">
        <div class="flex flex-col gap-3 p-4">
          <h1 id="stopped-title" class="text-md font-semibold">
            Server stopped
          </h1>
          <pre class="rounded-md border border-line bg-bg px-3 py-2 font-mono text-[0.8rem] text-fg">
            <span class="text-fg-subtle select-none">$ </span>runnel ui
          </pre>
        </div>
      </Panel>
    </div>
  );
}
