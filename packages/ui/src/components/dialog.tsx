import { Dialog as K } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: JSX.Element;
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
        <K.Overlay class="fixed inset-0 z-50 bg-overlay rn-overlay" />
        <div class="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain p-4 pt-[12vh]">
          <K.Content
            ref={() => {
              const active = document.activeElement;
              returnTo = active instanceof HTMLElement && active !== document.body ? active : null;
            }}
            onOpenAutoFocus={(event) => {
              // This comes a frame or more after opening. Someone quick may be in a field by
              // then, and what they type or paste must not end up in another one.
              const content = event.currentTarget;
              if (content instanceof Node && content.contains(document.activeElement))
                event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              // What opened it can be gone, such as the row that was just removed.
              const target = returnTo?.isConnected ? returnTo : document.getElementById("main");
              if (target) {
                event.preventDefault();
                target.focus({ preventScroll: true });
              }
            }}
            class={cn(
              "relative w-full max-w-md overflow-hidden rounded-lg bg-raised shadow-dialog outline-none rn-dialog",
              props.class
            )}
          >
            <div class="flex items-start pt-4 pr-12 pb-3 pl-4">
              <K.Title class="min-w-0 text-md font-semibold wrap-anywhere text-fg">
                {props.title}
              </K.Title>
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
              class="absolute top-3 right-3 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-subtle rn-press [--rn-press-scale:0.92] hover:bg-hover hover:text-fg"
            >
              <Icon name="x" />
            </K.CloseButton>
          </K.Content>
        </div>
      </K.Portal>
    </K>
  );
}
