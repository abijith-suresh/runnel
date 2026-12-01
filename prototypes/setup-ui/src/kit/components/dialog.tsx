import { Dialog as K } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: JSX.Element;
  description?: JSX.Element;
  children?: JSX.Element;
  /** Action buttons, right-aligned. Put the primary action last. */
  footer?: JSX.Element;
  /** Wrap the body and footer in a form; Enter submits. */
  onSubmit?: (event: SubmitEvent) => void;
  class?: string;
}

/**
 * A modal dialog. Focus moves into it on open, stays trapped inside, and returns to the
 * element that opened it on close. Escape and a click on the backdrop close it.
 */
export function Dialog(props: DialogProps) {
  // Kobalte returns focus only to its own Trigger. These dialogs open from any button or
  // menu item, so remember what had focus and go back to it.
  let returnTo: HTMLElement | null = null;
  const body = () => (
    <>
      <Show when={props.children}>
        <div class="flex flex-col gap-4 px-4 pb-4 text-base text-fg-muted">{props.children}</div>
      </Show>
      <Show when={props.footer}>
        <div class="flex items-center justify-end gap-2 border-t border-line bg-surface px-4 py-3">
          {props.footer}
        </div>
      </Show>
    </>
  );
  return (
    <K open={props.open} onOpenChange={props.onOpenChange}>
      <K.Portal>
        <K.Overlay class="fixed inset-0 z-50 bg-overlay animate-[rn-fade-in_120ms_var(--rn-ease)]" />
        <div class="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain p-4 pt-[12vh]">
          <K.Content
            onOpenAutoFocus={() => {
              const active = document.activeElement;
              returnTo = active instanceof HTMLElement && active !== document.body ? active : null;
            }}
            onCloseAutoFocus={(event) => {
              if (returnTo?.isConnected) {
                event.preventDefault();
                returnTo.focus({ preventScroll: true });
              }
              returnTo = null;
            }}
            class={cn(
              "relative w-full max-w-md overflow-hidden rounded-lg bg-raised shadow-dialog outline-none animate-[rn-pop-in_140ms_var(--rn-ease)]",
              props.class
            )}
          >
            <div class="flex items-start pt-4 pr-12 pb-3 pl-4">
              <div class="flex min-w-0 flex-col gap-1">
                <K.Title class="text-md font-semibold text-fg">{props.title}</K.Title>
                <Show when={props.description}>
                  <K.Description class="text-base text-fg-muted">{props.description}</K.Description>
                </Show>
              </div>
            </div>
            <Show when={props.onSubmit} fallback={body()}>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  props.onSubmit?.(event);
                }}
              >
                {body()}
              </form>
            </Show>
            {/* Last in the DOM so that opening focuses the first field or action, not Close. */}
            <K.CloseButton
              aria-label="Close"
              class="absolute top-3 right-3 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg"
            >
              <Icon name="x" />
            </K.CloseButton>
          </K.Content>
        </div>
      </K.Portal>
    </K>
  );
}
