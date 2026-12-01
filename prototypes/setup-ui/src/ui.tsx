import type { JSX } from "@solidjs/web";
import { createSignal, For, omit, onSettled, Show } from "solid-js";
import { proto, resetData, setProto, setToasts, toasts } from "./data";

export function Icon(props: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      class="icon"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {paths[props.name]()}
    </svg>
  );
}

const paths = {
  plus: () => <path d="M8 3v10M3 8h10" />,
  chevron: () => <path d="M6 3.5 10.5 8 6 12.5" />,
  back: () => <path d="M10 3.5 5.5 8 10 12.5" />,
  lock: () => (
    <>
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </>
  ),
  check: () => <path d="m3.5 8.5 3 3 6-7" />,
  x: () => <path d="m4 4 8 8M12 4l-8 8" />,
  play: () => <path d="M5 3.5v9l7-4.5z" />,
  edit: () => <path d="M10.5 3 13 5.5 6 12.5H3.5V10z" />,
  trash: () => <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" />,
  eye: () => (
    <>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  eyeOff: () => (
    <path d="M2 2l12 12M6.5 4C7 3.7 7.5 3.5 8 3.5c4 0 6.5 4.5 6.5 4.5l-1.6 2M4 5.4C2.4 6.6 1.5 8 1.5 8S4 12.5 8 12.5c1 0 1.9-.3 2.7-.7" />
  ),
  key: () => (
    <>
      <circle cx="5" cy="11" r="2.5" />
      <path d="m6.8 9.2 6-6M11 5l1.5 1.5" />
    </>
  ),
  copy: () => (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5V3A1.5 1.5 0 0 0 9 1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.5" />
    </>
  ),
  pulse: () => <path d="M1.5 8h3l1.5-4 3 8 1.5-4h4" />,
  star: () => <path d="m8 2 1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z" />,
  dots: () => (
    <>
      <circle cx="3.5" cy="8" r=".6" fill="currentColor" />
      <circle cx="8" cy="8" r=".6" fill="currentColor" />
      <circle cx="12.5" cy="8" r=".6" fill="currentColor" />
    </>
  ),
  power: () => <path d="M8 2v6M4.5 4.2a5 5 0 1 0 7 0" />,
  alert: () => <path d="M8 2.5 14 13H2zM8 6.5v3M8 11.3v.2" />,
};

export function Button(
  props: {
    kind?: "primary" | "ghost" | "danger" | "plain";
    small?: boolean;
    icon?: keyof typeof paths;
    children?: JSX.Element;
  } & JSX.ButtonHTMLAttributes<HTMLButtonElement>
) {
  const rest = omit(props, "kind", "small", "icon", "children", "class");
  return (
    <button
      type="button"
      {...rest}
      class={`btn btn-${props.kind ?? "plain"} ${props.small ? "btn-sm" : ""} ${props.class ?? ""}`}
    >
      <Show when={props.icon}>{(n) => <Icon name={n()} />}</Show>
      <Show when={props.children}>
        <span>{props.children}</span>
      </Show>
    </button>
  );
}

export function Dialog(props: {
  title: string;
  onClose: () => void;
  children: JSX.Element;
  footer: JSX.Element;
  tone?: "danger";
}) {
  onSettled(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div class="scrim" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        class={`dialog ${props.tone === "danger" ? "dialog-danger" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
      >
        <header class="dialog-head">
          <h2>{props.title}</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={() => props.onClose()}>
            <Icon name="x" />
          </button>
        </header>
        <div class="dialog-body">{props.children}</div>
        <footer class="dialog-foot">{props.footer}</footer>
      </div>
    </div>
  );
}

export function Toasts() {
  return (
    <div class="toasts" aria-live="polite">
      <For each={toasts()}>
        {(t) => (
          <div class="toast">
            <Icon name="check" />
            <div class="toast-text">
              <span>{t.text}</span>
              <Show when={t.code}>
                <code>{t.code}</code>
              </Show>
            </div>
            <Show when={t.undo}>
              <button
                type="button"
                class="toast-undo"
                onClick={() => {
                  t.undo?.();
                  setToasts((all) => all.filter((x) => x.id !== t.id));
                }}
              >
                Undo
              </button>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

export function ProtoPanel() {
  const [open, setOpen] = createSignal(false);
  return (
    <div class={`proto ${open() ? "proto-open" : ""}`}>
      <Show
        when={open()}
        fallback={
          <button type="button" class="proto-pill" onClick={() => setOpen(true)}>
            Prototype
          </button>
        }
      >
        <div class="proto-panel">
          <div class="proto-head">
            <strong>Prototype controls</strong>
            <button
              type="button"
              class="icon-btn"
              aria-label="Close"
              onClick={() => setOpen(false)}
            >
              <Icon name="x" />
            </button>
          </div>
          <p class="proto-note">Fake data. Not part of the real UI.</p>
          <label class="proto-row">
            <span>Remove confirmation</span>
            <select
              value={proto.confirmStyle}
              onChange={(e) =>
                setProto((p) => {
                  p.confirmStyle = e.currentTarget.value as "simple" | "typed";
                })
              }
            >
              <option value="simple">A · one click</option>
              <option value="typed">B · type the name</option>
            </select>
          </label>
          <label class="proto-row">
            <span>Make the next test time out</span>
            <input
              type="checkbox"
              checked={proto.failNextTest}
              onChange={(e) =>
                setProto((p) => {
                  p.failNextTest = e.currentTarget.checked;
                })
              }
            />
          </label>
          <Button small kind="ghost" onClick={() => resetData()}>
            Reset fake data
          </Button>
        </div>
      </Show>
    </div>
  );
}

export function ProviderMark(props: { provider: string }) {
  return <span class="provider">{props.provider === "mongodb" ? "MongoDB" : props.provider}</span>;
}
