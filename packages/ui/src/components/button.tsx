import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "icon" | "icon-sm";

const base =
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium text-base select-none rn-press disabled:cursor-default disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-primary text-primary-fg not-disabled:hover:bg-primary-hover",
  secondary:
    "border border-line-strong bg-bg text-fg shadow-[0_1px_0_0_var(--rn-hover)] not-disabled:hover:bg-hover",
  ghost: "text-fg-muted not-disabled:hover:bg-hover not-disabled:hover:text-fg",
  danger: "bg-danger text-danger-fg not-disabled:hover:bg-danger-hover",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-control-sm px-2.5",
  md: "h-control px-3",
  // Small targets press deeper so the feedback stays visible.
  icon: "size-control [--rn-press-scale:0.92]",
  "icon-sm": "size-control-sm [--rn-press-scale:0.92]",
};

/** Class names for a button look, for elements that are not <button> (links, triggers). */
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "md") {
  return cn(base, variants[variant], sizes[size]);
}

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button(props: ButtonProps) {
  const rest = omit(props, "variant", "size", "class", "type");
  return (
    <button
      type={props.type ?? "button"}
      class={cn(buttonClass(props.variant, props.size), props.class)}
      {...rest}
    />
  );
}

export interface ButtonLinkProps extends JSX.AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

/** A link that looks like a button, for navigation. */
export function ButtonLink(props: ButtonLinkProps) {
  const rest = omit(props, "variant", "size", "class");
  return <a class={cn(buttonClass(props.variant, props.size), props.class)} {...rest} />;
}
