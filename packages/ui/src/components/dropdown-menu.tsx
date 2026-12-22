import { DropdownMenu as K } from "@kobalte/core/dropdown-menu";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { buttonClass } from "./button";
import { cn } from "./cn";
import { popoverClass, popoverItemClass } from "./popover";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Shown in red: removals and other destructive actions. */
  danger?: boolean;
  /** Start a new group above this item. */
  separated?: boolean;
}

export interface DropdownMenuProps {
  items: MenuItem[];
  /** Trigger content: a label, an icon, or both. */
  trigger: JSX.Element;
  /** Accessible name for icon-only triggers. */
  "aria-label"?: string;
}

/** A button that opens a list of actions. Arrow keys move, Enter selects, Escape closes. */
export function DropdownMenu(props: DropdownMenuProps) {
  // Runs once the menu is gone and the trigger has focus again. A dialog opened any earlier
  // loses its focus to the closing menu, and could not give it back to the trigger.
  let selected: (() => void) | undefined;
  return (
    <K placement="bottom-end" gutter={4}>
      <K.Trigger
        aria-label={props["aria-label"]}
        class={cn(buttonClass("ghost", "icon-sm"), "data-expanded:bg-hover data-expanded:text-fg")}
      >
        {props.trigger}
      </K.Trigger>
      <K.Portal>
        <K.Content
          class={popoverClass}
          onCloseAutoFocus={() => {
            if (selected) setTimeout(selected);
            selected = undefined;
          }}
        >
          <For each={props.items}>
            {(item) => (
              <>
                <Show when={item.separated}>
                  <K.Separator class="-mx-1 my-1 border-line" />
                </Show>
                <K.Item
                  class={cn(
                    popoverItemClass,
                    item.danger ? "text-danger data-highlighted:bg-danger-soft" : "text-fg"
                  )}
                  onSelect={() => {
                    selected = item.onSelect;
                  }}
                >
                  {item.label}
                </K.Item>
              </>
            )}
          </For>
        </K.Content>
      </K.Portal>
    </K>
  );
}
