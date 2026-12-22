import { Combobox as K } from "@kobalte/core/combobox";
import { createMemo, createSignal } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";
import { InlineError } from "./inline-error";
import { inputClass, labelClass } from "./input";
import { popoverClass, popoverItemClass } from "./popover";

export interface ComboboxProps {
  label: string;
  /** Names to choose from. Any other name can be typed. */
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  /** What the list calls a typed name that isn't one of the options. */
  newLabel: string;
  error?: string | null | false;
  class?: string;
}

/** A name to pick from a list or to type, for something that may not exist yet. */
export function Combobox(props: ComboboxProps) {
  const [open, setOpen] = createSignal(false);
  const known = () => props.options.includes(props.value);
  // What is typed is always the choice, so there is nothing to confirm or to lose on leaving.
  const options = createMemo(() =>
    props.value && !known() ? [...props.options, props.value] : [...props.options]
  );
  return (
    <K<string>
      class={cn("flex flex-col gap-1.5", props.class)}
      options={options()}
      // A complete name filters nothing, so the others stay in view.
      defaultFilter={(option: string, text: string) => known() || option.includes(text)}
      open={open()}
      onOpenChange={setOpen}
      value={props.value || null}
      onChange={(value: string | null) => value && props.onChange(value)}
      onInputChange={(text: string) => text !== props.value && props.onChange(text)}
      validationState={props.error ? "invalid" : "valid"}
      noResetInputOnBlur
      disallowEmptySelection
      gutter={4}
      itemComponent={(item) => (
        <K.Item item={item.item} class={cn(popoverItemClass, "pr-8")}>
          {props.options.includes(item.item.rawValue) ? (
            <>
              <K.ItemLabel class="truncate font-mono text-mono">{item.item.rawValue}</K.ItemLabel>
              <K.ItemIndicator class="absolute right-2 inline-flex text-fg">
                <Icon name="check" size={14} />
              </K.ItemIndicator>
            </>
          ) : (
            <K.ItemLabel class="flex min-w-0 items-center gap-1.5">
              <Icon name="plus" size={14} />
              <span class="shrink-0">{props.newLabel}</span>
              <span class="truncate font-mono text-mono">{item.item.rawValue}</span>
            </K.ItemLabel>
          )}
        </K.Item>
      )}
    >
      <K.Label class={labelClass}>{props.label}</K.Label>
      <K.Control class="relative flex items-center">
        <K.Input
          class={cn(inputClass, "pr-9 font-mono text-mono")}
          onClick={(event: MouseEvent & { currentTarget: HTMLInputElement }) => {
            if (open() || !options().length) return;
            setOpen(true);
            // Typing now replaces the name instead of adding to it.
            event.currentTarget.select();
          }}
          onKeyDown={(event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
            if (event.key === "Enter" && !event.currentTarget.hasAttribute("aria-activedescendant"))
              setOpen(false);
          }}
        />
        <K.Trigger
          tabindex={-1}
          class="absolute right-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-sm text-fg-subtle hover:text-fg"
        >
          <Icon name="chevron-down" size={14} />
        </K.Trigger>
      </K.Control>
      <K.ErrorMessage as={InlineError}>{props.error}</K.ErrorMessage>
      <K.Portal>
        {/* Kobalte's mark for what a dialog must not hide from screen readers. */}
        <K.Content data-kb-top-layer="" class={popoverClass}>
          <K.Listbox class="max-h-56 overflow-y-auto outline-none" />
        </K.Content>
      </K.Portal>
    </K>
  );
}
