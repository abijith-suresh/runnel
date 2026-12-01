import type { JSX } from "@solidjs/web";
import { omit, Show } from "solid-js";
import { cn } from "./cn";

/** A bordered surface that groups related content. */
export function Panel(props: JSX.HTMLAttributes<HTMLElement>) {
  const rest = omit(props, "class");
  return (
    <section
      class={cn("overflow-hidden rounded-lg border border-line bg-surface", props.class)}
      {...rest}
    />
  );
}

export interface PanelHeaderProps {
  title: JSX.Element;
  /** Heading id, for aria-labelledby on the panel. */
  id?: string;
  actions?: JSX.Element;
  class?: string;
}

export function PanelHeader(props: PanelHeaderProps) {
  return (
    <header
      class={cn(
        "flex min-h-11 items-center justify-between gap-3 border-b border-line px-4 py-2",
        props.class
      )}
    >
      <h2 id={props.id} class="text-base font-medium text-fg">
        {props.title}
      </h2>
      <Show when={props.actions}>
        <div class="flex items-center gap-2">{props.actions}</div>
      </Show>
    </header>
  );
}

/** A full-width row inside a panel: content on the left, controls on the right. */
export function PanelRow(props: { children: JSX.Element; class?: string }) {
  return (
    <div
      class={cn(
        "flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-3 last:border-b-0",
        props.class
      )}
    >
      {props.children}
    </div>
  );
}
