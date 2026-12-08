import { Select as K } from "@kobalte/core/select";
import { Show } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";
import { errorClass, labelClass } from "./input";
import { popoverClass, popoverItemClass } from "./popover";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  options: SelectOption[];
  value?: string | null;
  onChange?: (value: string | null) => void;
  label?: string;
  "aria-label"?: string;
  placeholder?: string;
  error?: string | null | false;
  name?: string;
  disabled?: boolean;
  /** Render the values in monospace. */
  mono?: boolean;
  class?: string;
}

/** A single-choice listbox with keyboard type-ahead. */
export function Select(props: SelectProps) {
  const selected = () => props.options.find((o) => o.value === props.value) ?? null;
  return (
    <K<SelectOption>
      class={cn("flex flex-col gap-1.5", props.class)}
      options={props.options}
      optionValue="value"
      optionTextValue="label"
      optionDisabled="disabled"
      value={selected()}
      onChange={(o: SelectOption | null) => {
        // Kobalte re-reports the current value when the options array is replaced.
        const next = o?.value ?? null;
        if (next !== (props.value ?? null)) props.onChange?.(next);
      }}
      placeholder={props.placeholder}
      name={props.name}
      disabled={props.disabled}
      validationState={props.error ? "invalid" : "valid"}
      gutter={4}
      sameWidth
      itemComponent={(item) => (
        <K.Item item={item.item} class={cn(popoverItemClass, "pr-8")}>
          <K.ItemLabel class={cn("truncate", props.mono && "font-mono text-[0.8rem]")}>
            {item.item.rawValue.label}
          </K.ItemLabel>
          <K.ItemIndicator class="absolute right-2 inline-flex text-fg">
            <Icon name="check" size={14} />
          </K.ItemIndicator>
        </K.Item>
      )}
    >
      <Show when={props.label}>
        <K.Label class={labelClass}>{props.label}</K.Label>
      </Show>
      <K.Trigger
        aria-label={props["aria-label"]}
        class="flex h-control w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-line-strong bg-bg pr-2 pl-2.5 text-left text-base text-fg outline-none transition-[border-color] hover:border-fg-subtle focus-visible:border-accent focus-visible:shadow-[0_0_0_3px_var(--rn-accent-soft)] disabled:opacity-50 data-invalid:border-danger"
      >
        <K.Value<SelectOption>
          class={cn(
            "truncate data-placeholder-shown:text-fg-subtle",
            props.mono && "font-mono text-[0.8rem]"
          )}
        >
          {(state) => state.selectedOption()?.label}
        </K.Value>
        <K.Icon class="inline-flex text-fg-subtle">
          <Icon name="chevron-down" size={14} />
        </K.Icon>
      </K.Trigger>
      <K.ErrorMessage class={errorClass}>{props.error}</K.ErrorMessage>
      <K.Portal>
        <K.Content class={popoverClass}>
          <K.Listbox class="max-h-72 overflow-y-auto outline-none" />
        </K.Content>
      </K.Portal>
    </K>
  );
}
