import { createMemo } from "solid-js";
import { cn } from "./cn";

export interface ListIndicatorProps {
  /** The selected item's position, or -1 for none. */
  index: number;
  /** Inline insets matching the list's padding, such as "inset-x-2". */
  class?: string;
}

/**
 * The selection highlight of a vertical list whose items are all h-8 with a 1 px gap, such as
 * the sidebar. It moves to the selected item with a transform and a fast spring, and jumps
 * under reduced motion. It also jumps when it first appears, so it never slides in from the
 * top. Render it first inside a `relative` list and make the items `relative` so their text
 * paints above it.
 */
export function ListIndicator(props: ListIndicatorProps) {
  const place = createMemo<{ index: number; jump: boolean }>(
    (previous?: { index: number; jump: boolean }) => ({
      index: props.index,
      jump: !previous || previous.index < 0,
    })
  );
  return (
    <span
      aria-hidden="true"
      class={cn(
        "pointer-events-none absolute top-0 h-8 rounded-md bg-active transition-transform duration-(--rn-spring-fast-duration) ease-spring-fast",
        place().jump && "transition-none",
        place().index < 0 && "invisible",
        props.class
      )}
      style={{ transform: `translateY(calc(${Math.max(0, place().index)} * (100% + 1px)))` }}
    />
  );
}
