import type { JSX } from "@solidjs/web";
import { For, omit, onSettled, Show } from "solid-js";
import { setToasts, toasts } from "./data";

const paths = {
  plus: () => <path d="M8 3v10M3 8h10" />,
  chevron: () => <path d="M6 3.5 10.5 8 6 12.5" />,
  back: () => <path d="M10 3.5 5.5 8 10 12.5" />,
  check: () => <path d="m3.5 8.5 3 3 6-7" />,
  x: () => <path d="m4 4 8 8M12 4l-8 8" />,
  eye: () => (
    <>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  eyeOff: () => (
    <path d="M2 2l12 12M6.5 4C7 3.7 7.5 3.5 8 3.5c4 0 6.5 4.5 6.5 4.5l-1.6 2M4 5.4C2.4 6.6 1.5 8 1.5 8S4 12.5 8 12.5c1 0 1.9-.3 2.7-.7" />
  ),
};

export type IconName = keyof typeof paths;

export function Icon(props: { name: IconName; size?: number }) {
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

export function Button(
  props: {
    kind?: "primary" | "ghost" | "danger" | "plain";
    small?: boolean;
    icon?: IconName;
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
  children?: JSX.Element;
  footer: JSX.Element;
}) {
  onSettled(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div class="scrim" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="dialog" role="dialog" aria-modal="true" aria-label={props.title}>
        <header class="dialog-head">
          <h2>{props.title}</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={() => props.onClose()}>
            <Icon name="x" />
          </button>
        </header>
        <Show when={props.children}>
          <div class="dialog-body">{props.children}</div>
        </Show>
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
            <span class="toast-text">{t.text}</span>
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

/** OK / Failed / Not tested / Testing… */
export function TestState(props: { testing: boolean; ok: boolean | undefined }) {
  const kind = () =>
    props.testing ? "testing" : props.ok === undefined ? "untested" : props.ok ? "ok" : "error";
  return (
    <span class={`status status-${kind()}`}>
      <span class="status-dot" />
      {{ testing: "Testing…", untested: "Not tested", ok: "OK", error: "Failed" }[kind()]}
    </span>
  );
}
