import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { cn } from "./cn";
import { Icon, type IconName } from "./icon";

export interface EmptyStateProps {
  title: JSX.Element;
  /** One sentence under the title: why it is empty, or what fills it. */
  description?: JSX.Element;
  icon?: IconName;
  /** The one action that fills this space. */
  action?: JSX.Element;
  class?: string;
}

/**
 * Shown in place of a list or table that has nothing in it yet. Empty states are rare, so its
 * parts enter one after another: icon, words, then the action.
 */
export function EmptyState(props: EmptyStateProps) {
  return (
    <div
      class={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line-strong px-6 py-12 text-center",
        props.class
      )}
    >
      <Show when={props.icon}>
        {(name) => (
          <span class="inline-flex size-9 items-center justify-center rounded-md border border-line bg-surface text-fg-muted rn-enter [--rn-i:0]">
            <Icon name={name()} />
          </span>
        )}
      </Show>
      <div class="flex flex-col gap-1 rn-enter [--rn-i:1]">
        <p class="text-md text-fg-muted">{props.title}</p>
        <Show when={props.description}>
          <p class="max-w-sm text-sm text-fg-subtle">{props.description}</p>
        </Show>
      </div>
      <Show when={props.action}>
        <div class="rn-enter [--rn-i:2]">{props.action}</div>
      </Show>
    </div>
  );
}
