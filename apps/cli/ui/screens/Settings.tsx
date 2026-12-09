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
import { createEffect, createSignal, flush, onCleanup, Show } from "solid-js";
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
import { enter, megabytes, setThemeChoice, themeChoice } from "../model";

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

function NumberSetting(props: { field: Field; settings: SettingsData; step: number }) {
  const id = `setting-${props.field.key}`;
  const shown = () => {
    const value = props.settings[props.field.key] / props.field.scale;
    return String(Math.round(value * 100) / 100);
  };
  const [error, setError] = createSignal<string | null>(null);
  // A brief "Saved" beside the field confirms the commit; it goes without animating.
  const [saved, setSaved] = createSignal(false);
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(savedTimer));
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
    if (stored !== props.settings[key] && (await save({ [key]: stored }))) {
      setSaved(true);
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => setSaved(false), 2000);
    }
    if (!editing) input.value = shown();
  };
  return (
    <PanelRow class={enter(props.step)}>
      <label for={id}>{props.field.label}</label>
      <div class="flex flex-col items-end gap-1.5">
        <div class="flex items-center gap-3">
          <span role="status" class="text-sm text-success">
            <Show when={saved()}>
              <span class={`flex items-center gap-1 ${enter(0)}`}>
                <Icon name="check" size={14} />
                Saved
              </span>
            </Show>
          </span>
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
              onInput={() => setSaved(false)}
              onChange={() => void commit()}
            />
            <span class="pointer-events-none absolute right-2.5 text-sm text-fg-subtle">
              {props.field.unit}
            </span>
          </div>
        </div>
        <Show when={error()}>
          <p id={`${id}-error`} class={`flex items-center gap-1.5 text-sm text-danger ${enter(0)}`}>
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
  let stopButton: HTMLButtonElement | undefined;
  let cancelButton: HTMLButtonElement | undefined;
  // The confirmation replaces the button that had focus; keep the keyboard where it was.
  const ask = (open: boolean) => {
    setConfirm(open);
    flush();
    (open ? cancelButton : stopButton)?.focus();
  };
  // The theme applies at once; it rolls back if the server refuses it.
  const pickTheme = async (theme: Theme) => {
    setThemeChoice(theme);
    await save({ theme });
    setThemeChoice(null);
  };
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
            {fields.map((field, index) => (
              <NumberSetting field={field} settings={settings()} step={index} />
            ))}
            <PanelRow class={enter(fields.length)}>
              <span>Theme</span>
              <SegmentedControl
                aria-label="Theme"
                value={themeChoice() ?? settings().theme}
                onChange={(theme) => void pickTheme(theme as Theme)}
                options={(["system", "dark", "light"] as const).map((t) => ({
                  value: t,
                  label: t[0]?.toUpperCase() + t.slice(1),
                }))}
              />
            </PanelRow>
            <PanelRow class={enter(fields.length + 1)}>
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
                  <Button ref={stopButton} size="sm" onClick={() => ask(true)}>
                    Stop server
                  </Button>
                }
              >
                <span class={`flex items-center gap-2 ${enter(0)}`}>
                  <Button
                    ref={cancelButton}
                    size="sm"
                    variant="ghost"
                    disabled={stopping()}
                    onClick={() => ask(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={stopping()}
                    onClick={() => void stop()}
                  >
                    {stopping() ? "Stopping…" : "Stop"}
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
