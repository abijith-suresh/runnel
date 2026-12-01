import {
  Button,
  Page,
  PageHeader,
  Panel,
  PanelRow,
  SegmentedControl,
  TextField,
  toast,
} from "@runnel/ui";
import { createSignal, onCleanup, Show } from "solid-js";
import {
  ApiError,
  data,
  lock,
  operate,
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
  const shown = () => {
    const value = props.settings[props.field.key] / props.field.scale;
    return String(Math.round(value * 100) / 100);
  };
  const [error, setError] = createSignal<string | null>(null);
  let input: HTMLInputElement | undefined;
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
    if (stored === props.settings[key]) return;
    if (!(await save({ [key]: stored }))) input.value = shown();
  };
  return (
    <PanelRow>
      <span>{props.field.label}</span>
      <TextField
        aria-label={props.field.label}
        type="number"
        min={props.field.min}
        max={props.field.max}
        mono
        class="w-32"
        suffix={props.field.unit}
        defaultValue={shown()}
        error={error()}
        ref={(el) => {
          input = el;
          el.addEventListener("change", () => void commit());
        }}
      />
    </PanelRow>
  );
}

export function Settings() {
  const [confirm, setConfirm] = createSignal(false);
  const [stopping, setStopping] = createSignal(false);
  void refreshStatus().catch(() => undefined);
  const timer = setInterval(() => {
    if (document.visibilityState === "visible") void refreshStatus().catch(() => undefined);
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
