import { SegmentedControl as K } from "@kobalte/core/segmented-control";
import type { JSX } from "@solidjs/web";
import { For } from "solid-js";

export interface SegmentedOption {
  value: string;
  label: JSX.Element;
}

export interface SegmentedControlProps {
  options: SegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  "aria-label": string;
}

/** A compact single choice between a few options. A radio group underneath. */
export function SegmentedControl(props: SegmentedControlProps) {
  return (
    <K
      value={props.value}
      onChange={props.onChange}
      aria-label={props["aria-label"]}
      class="relative"
    >
      <div
        role="presentation"
        class="flex h-control w-fit items-center rounded-md border border-line bg-surface p-0.5"
      >
        {/* Kobalte positions the indicator with a transform from the root's top-left. */}
        <K.Indicator class="absolute top-0 left-0 rounded-[5px] bg-active shadow-[inset_0_0_0_1px_var(--rn-line-strong)] transition-[transform,width] duration-(--rn-spring-fast-duration) ease-spring-fast data-resizing:transition-none" />
        <For each={props.options}>
          {(option) => (
            <K.Item value={option.value} class="relative">
              <K.ItemInput class="peer sr-only" />
              <K.ItemLabel class="relative z-10 inline-flex h-[calc(var(--rn-control)-6px)] cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-base text-fg-muted transition-colors select-none hover:text-fg peer-focus-visible:outline-2 peer-focus-visible:outline-accent data-checked:text-fg">
                {option.label}
              </K.ItemLabel>
            </K.Item>
          )}
        </For>
      </div>
    </K>
  );
}
