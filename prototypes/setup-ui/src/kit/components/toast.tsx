import { Toast as K, toaster } from "@kobalte/core/toast";
import { Portal } from "@solidjs/web";
import { Show } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";

export interface ToastOptions {
  tone?: "neutral" | "success" | "danger";
  /** One follow-up action, such as Undo. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds before it closes itself. Defaults to 4000. */
  duration?: number;
}

/** Shows a short message in the corner. Returns its id. */
export function toast(message: string, options: ToastOptions = {}) {
  const tone = options.tone ?? "success";
  return toaster.show(
    (props) => (
      <K
        toastId={props.toastId}
        duration={options.duration}
        class="flex w-full items-center gap-2.5 rounded-lg bg-raised py-2.5 pr-2 pl-3 text-base text-fg shadow-popover data-closed:animate-[rn-toast-out_150ms_var(--rn-ease)_forwards] data-opened:animate-[rn-toast-in_180ms_var(--rn-ease)] data-swipe-move:translate-x-(--kb-toast-swipe-move-x) data-swipe-end:animate-[rn-toast-out_150ms_var(--rn-ease)_forwards]"
      >
        <Show when={tone !== "neutral"}>
          <span class={cn("inline-flex", tone === "success" ? "text-success" : "text-danger")}>
            <Icon name={tone === "success" ? "check" : "alert"} size={14} />
          </span>
        </Show>
        <K.Title class="min-w-0 flex-1 truncate">{message}</K.Title>
        <Show when={options.action}>
          {(action) => (
            <button
              type="button"
              class="inline-flex h-6 cursor-pointer items-center rounded-sm px-2 text-sm font-medium text-fg hover:bg-hover"
              onClick={() => {
                action().onClick();
                toaster.dismiss(props.toastId);
              }}
            >
              {action().label}
            </button>
          )}
        </Show>
        <K.CloseButton
          aria-label="Dismiss"
          class="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-fg-subtle hover:bg-hover hover:text-fg"
        >
          <Icon name="x" size={14} />
        </K.CloseButton>
      </K>
    ),
    {}
  );
}

/** Where toasts appear. Render it once, near the root of the app. */
export function Toaster() {
  return (
    <Portal>
      <K.Region limit={3} duration={4000} swipeDirection="right">
        <K.List class="fixed right-0 bottom-0 z-[60] m-0 flex w-full max-w-sm list-none flex-col gap-2 p-4 outline-none" />
      </K.Region>
    </Portal>
  );
}
