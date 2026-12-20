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
import { createSignal, flush, onCleanup, Show } from "solid-js";
import { LIMITS, type Settings as SettingsData } from "../../src/protocol.ts";
import { call, lock, overview } from "../api";
import { enter, megabytes, setThemeChoice, themeChoice } from "../model";

type Theme = SettingsData["theme"];
type Field = {
  key: "poolIdleTimeoutMs" | "idleTimeoutMs" | "historyLimit";
  label: string;
  unit: string;
  scale: number;
};
const fields: Field[] = [
  {
    key: "poolIdleTimeoutMs",
    label: "Close idle pools after",
    unit: "min",
    scale: 60000,
  },
  {
    key: "idleTimeoutMs",
    label: "Stop server when idle for",
    unit: "min",
    scale: 60000,
  },
  { key: "historyLimit", label: "History size", unit: "ops", scale: 1 },
];

async function save(patch: Partial<SettingsData>) {
  const reply = await call("settings set", patch);
  if (!reply.ok) toast(reply.error.message, { tone: "danger" });
  return reply.ok;
}

function NumberSetting(props: { field: Field; settings: SettingsData; step: number }) {
  const { key, scale } = props.field;
  const id = `setting-${key}`;
  const [low, high] = LIMITS.settings[key];
  const min = low / scale;
  const max = Math.floor(high / scale);
  const shown = () => String(Math.round((props.settings[key] / scale) * 100) / 100);
  const [draft, setDraft] = createSignal<string>();
  const [error, setError] = createSignal<string | null>(null);
  // A brief "Saved" beside the field confirms the commit; it goes without animating.
  const [saved, setSaved] = createSignal(false);
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(savedTimer));
  const commit = async (raw: string) => {
    const value = Number(raw);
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
    setDraft((current) => (current === raw ? undefined : current));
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
              value={draft() ?? shown()}
              id={id}
              type="number"
              inputmode="decimal"
              min={min}
              max={max}
              step="any"
              autocomplete="off"
              aria-invalid={error() ? "true" : undefined}
              aria-describedby={error() ? `${id}-error` : undefined}
              data-invalid={error() ? "" : undefined}
              class={cn(inputClass, "pr-10 font-mono text-[0.8rem]")}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setDraft(undefined);
                  setError(null);
                }
              }}
              onInput={(event) => {
                setDraft(event.currentTarget.value);
                setSaved(false);
              }}
              onChange={(event) => void commit(event.currentTarget.value)}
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
  const [memory, setMemory] = createSignal<number>();
  const controller = new AbortController();
  const status = async () => {
    if (document.visibilityState !== "visible") return;
    const reply = await call("server status", {}, controller.signal);
    if (reply.ok) setMemory(reply.data.rssBytes);
  };
  void status();
  const timer = setInterval(status, 10000);
  onCleanup(() => {
    controller.abort();
    clearInterval(timer);
  });
  const stop = async () => {
    setStopping(true);
    const reply = await call("server stop", {});
    if (reply.ok) return lock("stopped");
    setStopping(false);
    toast(reply.error.message, { tone: "danger" });
  };
  return (
    <Page>
      <PageHeader title="Settings" />
      <Show when={overview()?.settings}>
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
                <Show when={memory()}>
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
