import {
  Button,
  cn,
  Icon,
  inputClass,
  Page,
  PageHeader,
  Panel,
  PanelRow,
  SegmentedControl,
  toast,
} from "@runnel/ui";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import {
  ApiError,
  data,
  lock,
  operate,
  refresh,
  refreshStatus,
  type Settings as SettingsData,
  type Theme,
} from "../api";
import { megabytes } from "../model";

type Field = {
  key: "poolIdleTimeoutMs" | "idleTimeoutMs" | "historyLimit";
  label: string;
  unit: string;
  /** Shown value per stored value. */
  scale: number;
  min: number;
  max: number;
};
const fields: Field[] = [
  {
    key: "poolIdleTimeoutMs",
    label: "Close idle pools after",
    unit: "min",
    scale: 60000,
    min: 0,
    max: 35791,
  },
  {
    key: "idleTimeoutMs",
    label: "Stop server when idle for",
    unit: "min",
    scale: 60000,
    min: 0,
    max: 35791,
  },
  { key: "historyLimit", label: "History size", unit: "ops", scale: 1, min: 10, max: 1000 },
];

const failure = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : "The setting was not saved.";

async function save(patch: Partial<SettingsData>) {
  try {
    await operate({ action: "settings", patch });
    return true;
  } catch (cause) {
    toast(failure(cause), { tone: "danger" });
    return false;
  }
}

function NumberSetting(props: { field: Field; settings: SettingsData }) {
  const id = `setting-${props.field.key}`;
  const shown = () => {
    const value = props.settings[props.field.key] / props.field.scale;
    return String(Math.round(value * 100) / 100);
  };
  const [error, setError] = createSignal<string | null>(null);
  let input: HTMLInputElement | undefined;
  let editing = false;
  // Follow the saved value (a change from the terminal, say) unless the field is being edited.
  createEffect(shown, (value) => {
    if (input && !editing) input.value = value;
  });
  // Saved on commit (Enter or leaving the field), not on every keystroke.
  const commit = async () => {
    if (!input) return;
    const raw = input.value.trim();
    const value = Number(raw);
    const { min, max, scale, key } = props.field;
    if (raw === "" || !Number.isFinite(value) || value < min || value > max) {
      setError(`Enter ${min} to ${max}.`);
      return;
    }
    setError(null);
    const stored = Math.round(value * scale);
    if (stored !== props.settings[key]) await save({ [key]: stored });
    if (!editing) input.value = shown();
  };
  return (
    <PanelRow>
      <label for={id}>{props.field.label}</label>
      <div class="flex flex-col items-end gap-1.5">
        <div class="relative flex w-32 items-center">
          <input
            ref={(el) => {
              input = el;
              el.value = shown();
            }}
            id={id}
            type="number"
            inputmode="decimal"
            min={props.field.min}
            max={props.field.max}
            step="any"
            autocomplete="off"
            aria-invalid={error() ? "true" : undefined}
            aria-describedby={error() ? `${id}-error` : undefined}
            data-invalid={error() ? "" : undefined}
            class={cn(inputClass, "pr-10 font-mono text-[0.8rem]")}
            onFocus={() => {
              editing = true;
            }}
            onBlur={() => {
              editing = false;
              if (!error() && input) input.value = shown();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && input) {
                input.value = shown();
                setError(null);
              }
            }}
            onChange={() => void commit()}
          />
          <span class="pointer-events-none absolute right-2.5 text-sm text-fg-subtle">
            {props.field.unit}
          </span>
        </div>
        <Show when={error()}>
          <p id={`${id}-error`} class="flex items-center gap-1.5 text-sm text-danger">
            <Icon name="alert" size={14} />
            {error()}
          </p>
        </Show>
      </div>
    </PanelRow>
  );
}

export function Settings() {
  const [confirm, setConfirm] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  void refreshStatus().catch(() => undefined);
  const timer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    void refreshStatus().catch(() => undefined);
    void refresh().catch(() => undefined);
  }, 10000);
  onCleanup(() => clearInterval(timer));
  const stop = async () => {
    setStopping(true);
    try {
      await operate({ action: "stopServer" });
      lock("stopped");
    } catch (cause) {
      setStopping(false);
      toast(failure(cause), { tone: "danger" });
    }
  };
  return (
    <Page>
      <PageHeader title="Settings" />
      <Show when={data.config?.settings}>
        {(settings) => (
          <Panel class="max-w-2xl" aria-label="Settings">
            {fields.map((field) => (
              <NumberSetting field={field} settings={settings()} />
            ))}
            <PanelRow>
              <span>Theme</span>
              <SegmentedControl
                aria-label="Theme"
                value={settings().theme}
                onChange={(theme) => void save({ theme: theme as Theme })}
                options={(["system", "dark", "light"] as const).map((t) => ({
                  value: t,
                  label: t[0]?.toUpperCase() + t.slice(1),
                }))}
              />
            </PanelRow>
            <PanelRow>
              <span class="flex items-baseline gap-2">
                Server
                <Show when={data.status?.rssBytes}>
                  {(rss) => (
                    <span class="font-mono text-[0.8rem] text-fg-subtle">{megabytes(rss())}</span>
                  )}
                </Show>
              </span>
              <Show
                when={confirm()}
                fallback={
                  <Button size="sm" onClick={() => setConfirm(true)}>
                    Stop server
                  </Button>
                }
              >
                <span class="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={stopping()}
                    onClick={() => setConfirm(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={stopping()}
                    onClick={() => void stop()}
                  >
                    Stop
                  </Button>
                </span>
              </Show>
            </PanelRow>
          </Panel>
        )}
      </Show>
    </Page>
  );
}
