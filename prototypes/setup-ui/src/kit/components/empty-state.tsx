import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { cn } from "./cn";
import { Icon, type IconName } from "./icon";

export interface EmptyStateProps {
  title: JSX.Element;
  icon?: IconName;
  /** The one action that fills this space. */
  action?: JSX.Element;
  class?: string;
}

/** Shown in place of a list or table that has nothing in it yet. */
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
          <span class="inline-flex size-9 items-center justify-center rounded-md border border-line bg-surface text-fg-muted">
            <Icon name={name()} />
          </span>
        )}
      </Show>
      <p class="text-md text-fg-muted">{props.title}</p>
      <Show when={props.action}>{props.action}</Show>
    </div>
  );
}
