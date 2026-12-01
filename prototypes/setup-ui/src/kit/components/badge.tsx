import type { JSX } from "@solidjs/web";
import { cn } from "./cn";

export type Tone = "neutral" | "success" | "danger" | "warning" | "accent";

const badgeTones: Record<Tone, string> = {
  neutral: "border-line-strong text-fg-muted",
  success: "border-transparent bg-success-soft text-success",
  danger: "border-transparent bg-danger-soft text-danger",
  warning: "border-transparent bg-warning-soft text-warning",
  accent: "border-transparent bg-accent-soft text-accent",
};

export interface BadgeProps {
  tone?: Tone;
  mono?: boolean;
  class?: string;
  children: JSX.Element;
}

/** A small label for a state or a kind, such as a provider or "truncated". */
export function Badge(props: BadgeProps) {
  return (
    <span
      class={cn(
        "inline-flex h-5 items-center gap-1 rounded-sm border px-1.5 text-xs font-medium whitespace-nowrap",
        props.mono && "font-mono",
        badgeTones[props.tone ?? "neutral"],
        props.class
      )}
    >
      {props.children}
    </span>
  );
}

export type StatusKind = "ok" | "error" | "pending" | "idle";

const dotTones: Record<StatusKind, string> = {
  ok: "bg-success",
  error: "bg-danger",
  pending: "bg-warning animate-[rn-pulse_1.2s_ease-in-out_infinite]",
  idle: "bg-fg-subtle",
};

/** A coloured dot. Decorative: always pair it with text, as Status does. */
export function StatusDot(props: { status: StatusKind; class?: string }) {
  return (
    <span
      aria-hidden="true"
      class={cn("inline-block size-2 shrink-0 rounded-full", dotTones[props.status], props.class)}
    />
  );
}

const statusText: Record<StatusKind, string> = {
  ok: "text-fg",
  error: "text-danger",
  pending: "text-fg-muted",
  idle: "text-fg-muted",
};

/** A dot and its label, such as "OK", "Failed" or "Testing…". */
export function Status(props: { status: StatusKind; children: JSX.Element; class?: string }) {
  return (
    <span
      class={cn(
        "inline-flex items-center gap-2 text-base whitespace-nowrap",
        statusText[props.status],
        props.class
      )}
    >
      <StatusDot status={props.status} />
      {props.children}
    </span>
  );
}
