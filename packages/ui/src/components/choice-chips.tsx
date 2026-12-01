import { RadioGroup as K } from "@kobalte/core/radio-group";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { cn } from "./cn";
import { errorClass, labelClass } from "./input";

export interface ChoiceChipsOption {
  value: string;
  label: JSX.Element;
  /** Render the label in monospace (names). */
  mono?: boolean;
}

export interface ChoiceChipsProps {
  options: ChoiceChipsOption[];
  value?: string;
  onChange?: (value: string) => void;
  label?: string;
  "aria-label"?: string;
  error?: string | null | false;
  class?: string;
}

/** A wrapping row of single-choice chips, for picking one of a handful of names. */
export function ChoiceChips(props: ChoiceChipsProps) {
  return (
    <K
      value={props.value}
      onChange={props.onChange}
      aria-label={props["aria-label"]}
      validationState={props.error ? "invalid" : "valid"}
      class={cn("flex flex-col gap-1.5", props.class)}
    >
      <Show when={props.label}>
        <K.Label class={labelClass}>{props.label}</K.Label>
      </Show>
      <div role="presentation" class="flex flex-wrap gap-1.5">
        <For each={props.options}>
          {(option) => (
            <K.Item value={option.value} class="relative">
              <K.ItemInput class="peer sr-only" />
              <K.ItemLabel
                class={cn(
                  "inline-flex h-control-sm cursor-pointer items-center gap-1 rounded-md border border-line-strong px-2.5 text-base text-fg-muted transition-colors select-none hover:bg-hover hover:text-fg peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent data-checked:border-fg data-checked:bg-active data-checked:text-fg",
                  option.mono && "font-mono text-[0.8rem]"
                )}
              >
                {option.label}
              </K.ItemLabel>
            </K.Item>
          )}
        </For>
      </div>
      <K.ErrorMessage class={errorClass}>{props.error}</K.ErrorMessage>
    </K>
  );
}
