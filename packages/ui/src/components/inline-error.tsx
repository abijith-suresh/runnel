import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";

/**
 * What went wrong, next to where it happened. Add role="alert" when it answers something the
 * person just did and focus does not move to it.
 */
export function InlineError(props: JSX.HTMLAttributes<HTMLParagraphElement>) {
  const rest = omit(props, "class", "children");
  return (
    <p
      class={cn(
        "flex min-w-0 items-start gap-1.5 text-sm text-danger rn-enter [--rn-i:0]",
        props.class
      )}
      {...rest}
    >
      <Icon name="alert" size={14} class="mt-px" />
      <span class="min-w-0 wrap-anywhere">{props.children}</span>
    </p>
  );
}
