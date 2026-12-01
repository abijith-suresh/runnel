import { createSignal, For, Show } from "solid-js";
import { type Settings as S, setState, state } from "../data";
import { Button } from "../ui";

export const [stopped, setStopped] = createSignal(false);

type NumKey = "idlePoolMinutes" | "idleExitMinutes" | "historyLimit";

function NumberSetting(props: { field: NumKey; label: string; unit: string; min: number }) {
  return (
    <label class="setting">
      <span>{props.label}</span>
      <span class="unit-input">
        <input
          type="number"
          min={props.min}
          class="input mono"
          value={state.settings[props.field]}
          onChange={(e) => {
            const v = Number(e.currentTarget.value);
            if (Number.isFinite(v) && v >= props.min) {
              setState((s) => {
                s.settings[props.field] = v;
              });
            }
          }}
        />
        <span>{props.unit}</span>
      </span>
    </label>
  );
}

export function Settings() {
  const [confirm, setConfirm] = createSignal(false);
  return (
    <div class="page page-narrow">
      <header class="page-head">
        <h1>Settings</h1>
      </header>
      <div class="panel settings">
        <NumberSetting field="idlePoolMinutes" label="Close idle pools after" unit="min" min={1} />
        <NumberSetting
          field="idleExitMinutes"
          label="Stop server when idle for"
          unit="min"
          min={1}
        />
        <NumberSetting field="historyLimit" label="History size" unit="entries" min={10} />
        <div class="setting">
          <span id="theme-label">Theme</span>
          <div class="filter" role="radiogroup" aria-labelledby="theme-label">
            <For each={["system", "light", "dark"] as S["theme"][]}>
              {(t) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={state.settings.theme === t ? "true" : "false"}
                  class={state.settings.theme === t ? "on" : ""}
                  onClick={() =>
                    setState((s) => {
                      s.settings.theme = t;
                    })
                  }
                >
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              )}
            </For>
          </div>
        </div>
        <div class="setting">
          <span>Server</span>
          <Show
            when={confirm()}
            fallback={<Button onClick={() => setConfirm(true)}>Stop server</Button>}
          >
            <span class="inline-confirm">
              <Button kind="ghost" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
              <Button kind="danger" onClick={() => setStopped(true)}>
                Stop
              </Button>
            </span>
          </Show>
        </div>
      </div>
    </div>
  );
}

export function StoppedScreen() {
  return (
    <div class="stopped">
      <div class="stopped-card panel">
        <h1>Server stopped</h1>
        <pre class="cmd">$ runnel ui</pre>
      </div>
    </div>
  );
}
