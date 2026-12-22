import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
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

/** A full-width row inside a panel: content on the left, controls on the right. */
export function PanelRow(props: { children: JSX.Element; class?: string }) {
  return (
    <div
      class={cn(
        "flex min-h-14 items-center justify-between gap-4 border-b border-line px-4 py-3 last:border-b-0",
        props.class
      )}
    >
      {props.children}
    </div>
  );
}
