import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import { cn } from "./cn";

/**
 * Dense data table. Plain semantic <table> elements with the kit's look; wrap wide tables
 * so they scroll inside their container instead of the page.
 */
export function Table(props: JSX.HTMLAttributes<HTMLTableElement>) {
  const rest = omit(props, "class");
  return (
    <div class="w-full overflow-x-auto">
      <table class={cn("w-full border-collapse text-base tabular-nums", props.class)} {...rest} />
    </div>
  );
}

export function THead(props: JSX.HTMLAttributes<HTMLTableSectionElement>) {
  const rest = omit(props, "class");
  return <thead class={cn("border-b border-line", props.class)} {...rest} />;
}

export function TBody(props: JSX.HTMLAttributes<HTMLTableSectionElement>) {
  const rest = omit(props, "class");
  return <tbody class={cn("[&>tr:last-child]:border-b-0", props.class)} {...rest} />;
}

export function TR(props: JSX.HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean }) {
  const rest = omit(props, "class", "interactive");
  return (
    <tr
      class={cn(
        "border-b border-line",
        props.interactive && "transition-colors hover:bg-hover focus-within:bg-hover",
        props.class
      )}
      {...rest}
    />
  );
}

export function TH(props: JSX.ThHTMLAttributes<HTMLTableCellElement>) {
  const rest = omit(props, "class");
  return (
    <th
      scope="col"
      class={cn(
        "h-8 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-fg-subtle first:pl-4 last:pr-4",
        props.class
      )}
      {...rest}
    />
  );
}

export function TD(props: JSX.TdHTMLAttributes<HTMLTableCellElement>) {
  const rest = omit(props, "class");
  return (
    <td class={cn("h-row px-3 align-middle text-fg first:pl-4 last:pr-4", props.class)} {...rest} />
  );
}
