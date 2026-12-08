import { SegmentedControl as KSeg } from "@kobalte/core/segmented-control";
import { Tabs as K } from "@kobalte/core/tabs";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { cn } from "./cn";

export interface TabItem {
  value: string;
  label: JSX.Element;
  content: JSX.Element;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  "aria-label"?: string;
  class?: string;
}

/** Underlined tabs. Arrow keys move between tabs; the panel follows. */
export function Tabs(props: TabsProps) {
  return (
    <K
      value={props.value}
      defaultValue={props.defaultValue ?? props.items[0]?.value}
      onChange={props.onChange}
      class={cn("flex flex-col", props.class)}
    >
      <K.List aria-label={props["aria-label"]} class="relative flex gap-4 border-b border-line">
        <For each={props.items}>
          {(item) => (
            <K.Trigger
              value={item.value}
              disabled={item.disabled}
              class="-mb-px inline-flex h-9 cursor-pointer items-center text-base text-fg-muted rounded-sm outline-none transition-colors hover:text-fg focus-visible:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent data-disabled:opacity-50 data-selected:text-fg"
            >
              {item.label}
            </K.Trigger>
          )}
        </For>
        <K.Indicator class="absolute -bottom-px h-px bg-fg transition-[transform,width] duration-(--rn-spring-fast-duration) ease-spring-fast" />
      </K.List>
      <For each={props.items}>
        {(item) => (
          <K.Content
            value={item.value}
            class="rounded-sm pt-4 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {item.content}
          </K.Content>
        )}
      </For>
    </K>
  );
}

export interface SegmentedOption {
  value: string;
  label: JSX.Element;
}

export interface SegmentedControlProps {
  options: SegmentedOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  label?: string;
  "aria-label"?: string;
  class?: string;
}

/** A compact single choice between a few options. A radio group underneath. */
export function SegmentedControl(props: SegmentedControlProps) {
  return (
    <KSeg
      value={props.value}
      defaultValue={props.defaultValue}
      onChange={props.onChange}
      aria-label={props["aria-label"]}
      class={cn("relative flex flex-col gap-1.5", props.class)}
    >
      <Show when={props.label}>
        <KSeg.Label class="text-sm font-medium text-fg-muted">{props.label}</KSeg.Label>
      </Show>
      <div
        role="presentation"
        class="inline-flex h-control w-fit items-center rounded-md border border-line bg-surface p-0.5"
      >
        {/* Kobalte positions the indicator with a transform from the root's top-left. */}
        <KSeg.Indicator class="absolute top-0 left-0 rounded-[5px] bg-active shadow-[inset_0_0_0_1px_var(--rn-line-strong)] transition-[transform,width] duration-(--rn-spring-fast-duration) ease-spring-fast data-resizing:transition-none" />
        <For each={props.options}>
          {(option) => (
            <KSeg.Item value={option.value} class="relative">
              <KSeg.ItemInput class="peer sr-only" />
              <KSeg.ItemLabel class="relative z-10 inline-flex h-[calc(var(--rn-control)-6px)] cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-base text-fg-muted transition-colors select-none hover:text-fg peer-focus-visible:outline-2 peer-focus-visible:outline-accent data-checked:text-fg">
                {option.label}
              </KSeg.ItemLabel>
            </KSeg.Item>
          )}
        </For>
      </div>
    </KSeg>
  );
}
