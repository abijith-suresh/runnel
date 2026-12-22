import {
  Icon,
  Page,
  PageHeader,
  Panel,
  PanelRow,
  SegmentedControl,
  Switch,
  TextField,
  toast,
} from "@runnel/ui";
import { createSignal, onCleanup, Show } from "solid-js";
import { LIMITS, type Settings as SettingsData } from "../../src/protocol.ts";
import { call, overview } from "../api";
import { enter, setThemeChoice, themeChoice } from "../model";

type Theme = SettingsData["theme"];

async function save(patch: Partial<SettingsData>) {
  const reply = await call("config set", patch);
  if (!reply.ok) toast(reply.error.message, { tone: "danger" });
  return reply.ok;
}

const grouped = new Intl.NumberFormat();

function NumberSetting(props: {
  name: "scriptTimeoutMs" | "idleTimeoutMs" | "historyLimit";
  label: string;
  note?: string;
  unit?: string;
  /** How many stored units one shown unit is. */
  scale?: number;
  settings: SettingsData;
  step: number;
}) {
  const { name, scale = 1 } = props;
  const [low, high] = LIMITS.settings[name];
  const min = low / scale;
  const max = Math.floor(high / scale);
  const shown = () => {
    const value = props.settings[name] / scale;
    // A time set in a terminal can be so short that it would round to 0, which means never.
    return String(Math.round(value * 100) / 100 || Number(value.toPrecision(2)));
  };
  const [draft, setDraft] = createSignal<string>();
  const [error, setError] = createSignal<string | null>(null);
  // A brief "Saved" beside the field confirms the commit; it goes without animating.
  const [saved, setSaved] = createSignal(false);
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(savedTimer));
  const commit = async (raw: string) => {
    const value = Number(raw);
    if (raw === "" || !Number.isFinite(value) || value < min || value > max) {
      setError(`Enter ${min} to ${grouped.format(max)}.`);
      return;
    }
    setError(null);
    const stored = Math.round(value * scale);
    if (raw !== shown() && (await save({ [name]: stored }))) {
      setSaved(true);
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => setSaved(false), 2000);
    }
    setDraft((current) => (current === raw ? undefined : current));
  };
  return (
    <PanelRow class={enter(props.step)}>
      <div class="min-w-0">
        <label for={name}>{props.label}</label>
        <Show when={props.note}>
          <p id={`${name}-note`} class="text-sm text-fg-subtle">
            {props.note}
          </p>
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-3">
        <span role="status" class="text-sm text-success">
          <Show when={saved()}>
            <span class={`flex items-center gap-1 ${enter(0)}`}>
              <Icon name="check" size={14} />
              Saved
            </span>
          </Show>
        </span>
        <TextField
          id={name}
          aria-describedby={props.note && `${name}-note`}
          class="w-36"
          type="number"
          min={min}
          max={max}
          mono
          suffix={props.unit}
          value={draft() ?? shown()}
          error={error()}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            setDraft(undefined);
            setError(null);
          }}
          onChange={(value) => {
            setDraft(value);
            setSaved(false);
          }}
          onCommit={(value) => void commit(value)}
        />
      </div>
    </PanelRow>
  );
}

export function Settings() {
  // The theme applies at once; it rolls back if the server refuses it.
  const pickTheme = async (theme: Theme) => {
    setThemeChoice(theme);
    await save({ theme });
    setThemeChoice(null);
  };
  return (
    <Page>
      <PageHeader title="Settings" />
      <Show when={overview()?.settings}>
        {(settings) => (
          <Panel aria-label="Settings">
            <PanelRow class={enter(0)}>
              <span>Theme</span>
              <SegmentedControl
                aria-label="Theme"
                value={themeChoice() ?? settings().theme}
                onChange={(theme) => void pickTheme(theme as Theme)}
                options={[
                  { value: "system", label: "System" },
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
              />
            </PanelRow>
            <NumberSetting
              name="scriptTimeoutMs"
              label="Script time limit"
              note="0 means no limit."
              unit="minutes"
              scale={60_000}
              settings={settings()}
              step={1}
            />
            <PanelRow class={enter(2)}>
              <span>Keep history</span>
              <Switch
                aria-label="Keep history"
                checked={settings().historyEnabled}
                onChange={(historyEnabled) => void save({ historyEnabled })}
              />
            </PanelRow>
            <Show when={settings().historyEnabled}>
              <NumberSetting
                name="historyLimit"
                label="Commands to keep"
                settings={settings()}
                step={3}
              />
            </Show>
            <NumberSetting
              name="idleTimeoutMs"
              label="Stop when idle"
              note="Runnel starts again when it's needed. 0 keeps it running."
              unit="minutes"
              scale={60_000}
              settings={settings()}
              step={4}
            />
          </Panel>
        )}
      </Show>
    </Page>
  );
}
