import { Toast as K, toaster } from "@kobalte/core/toast";
import { Portal } from "@solidjs/web";
import { cn } from "./cn";
import { Icon } from "./icon";

export interface ToastOptions {
  tone?: "success" | "danger";
}

/** Shows a short message in the corner, for an outcome the page does not show by itself. */
export function toast(message: string, options: ToastOptions = {}) {
  const tone = options.tone ?? "success";
  return toaster.show(
    (props) => (
      <K
        toastId={props.toastId}
        class="flex w-full items-start gap-2.5 rounded-lg bg-raised py-2.5 pr-2 pl-3 text-base text-fg shadow-popover rn-toast"
      >
        <span class={cn("mt-1 inline-flex", tone === "success" ? "text-success" : "text-danger")}>
          <Icon name={tone === "success" ? "check" : "alert"} size={14} />
        </span>
        <K.Title class="my-0.5 min-w-0 flex-1 wrap-anywhere">{message}</K.Title>
        <K.CloseButton
          aria-label="Dismiss"
          class="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm text-fg-subtle rn-press [--rn-press-scale:0.92] hover:bg-hover hover:text-fg"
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
