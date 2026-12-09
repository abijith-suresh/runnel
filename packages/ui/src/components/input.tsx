import { TextField as K } from "@kobalte/core/text-field";
import type { JSX } from "@solidjs/web";
import { createSignal, omit, Show } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";

/** Class names for a text input, for raw <input> elements. */
export const inputClass =
  "h-control w-full min-w-0 rounded-md border border-line-strong bg-bg px-2.5 text-base text-fg outline-none transition-[border-color] placeholder:text-fg-subtle hover:border-fg-subtle focus-visible:border-accent focus-visible:shadow-[0_0_0_3px_var(--rn-accent-soft)] disabled:opacity-50 data-invalid:border-danger data-invalid:focus-visible:shadow-[0_0_0_3px_var(--rn-danger-soft)]";

export const labelClass = "text-sm font-medium text-fg-muted";
export const errorClass = "flex items-center gap-1.5 text-sm text-danger rn-enter [--rn-i:0]";

interface FieldProps {
  label?: string;
  /** Hidden label for fields that sit next to their own heading. */
  "aria-label"?: string;
  description?: JSX.Element;
  /** Shown, and marks the field invalid, when set. */
  error?: string | null | false;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  name?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  /** Render the value in monospace: names, hosts, strings. */
  mono?: boolean;
  autofocus?: boolean;
  class?: string;
  inputClass?: string;
  ref?: (el: HTMLInputElement) => void;
  onKeyDown?: JSX.EventHandler<HTMLInputElement, KeyboardEvent>;
}

export interface TextFieldProps extends FieldProps {
  type?: "text" | "email" | "url" | "search" | "number";
  min?: number;
  max?: number;
  /** Content inside the right edge of the input, such as a unit. */
  suffix?: JSX.Element;
}

function FieldShell(props: {
  label?: string | undefined;
  description?: JSX.Element;
  error?: string | null | false | undefined;
  children: JSX.Element;
}) {
  return (
    <>
      <Show when={props.label}>
        <K.Label class={labelClass}>{props.label}</K.Label>
      </Show>
      {props.children}
      <Show when={props.description}>
        <K.Description class="text-sm text-fg-subtle">{props.description}</K.Description>
      </Show>
      <K.ErrorMessage class={errorClass}>
        <Icon name="alert" size={14} />
        {props.error}
      </K.ErrorMessage>
    </>
  );
}

function rootProps(props: FieldProps) {
  return {
    get class() {
      return cn("flex flex-col gap-1.5", props.class);
    },
    get value() {
      return props.value;
    },
    get defaultValue() {
      return props.defaultValue;
    },
    get onChange() {
      return props.onChange;
    },
    get name() {
      return props.name;
    },
    get required() {
      return props.required;
    },
    get disabled() {
      return props.disabled;
    },
    get readOnly() {
      return props.readOnly;
    },
    get validationState() {
      return props.error ? ("invalid" as const) : ("valid" as const);
    },
  };
}

/** A labelled single-line input with an optional description and error. */
export function TextField(props: TextFieldProps) {
  return (
    <K {...rootProps(props)}>
      <FieldShell label={props.label} description={props.description} error={props.error}>
        <div class="relative flex items-center">
          <K.Input
            ref={props.ref}
            type={props.type ?? "text"}
            min={props.min}
            max={props.max}
            placeholder={props.placeholder}
            aria-label={props["aria-label"]}
            autofocus={props.autofocus}
            autocomplete="off"
            spellcheck="false"
            onKeyDown={props.onKeyDown}
            class={cn(
              inputClass,
              props.mono && "font-mono text-[0.8rem]",
              props.suffix !== undefined && "pr-10",
              props.inputClass
            )}
          />
          <Show when={props.suffix}>
            <span class="pointer-events-none absolute right-2.5 text-sm text-fg-subtle">
              {props.suffix}
            </span>
          </Show>
        </div>
      </FieldShell>
    </K>
  );
}

export interface SecretFieldProps extends FieldProps {
  /** Controlled visibility. Leave unset to let the field manage it. */
  revealed?: boolean;
  onRevealedChange?: (revealed: boolean) => void;
}

/**
 * A masked input for secrets such as connection strings. The value is hidden until the
 * user asks to see it; the toggle is a real button with a stateful label.
 */
export function SecretField(props: SecretFieldProps) {
  const [own, setOwn] = createSignal(false);
  const revealed = () => props.revealed ?? own();
  const toggle = () => {
    const next = !revealed();
    setOwn(next);
    props.onRevealedChange?.(next);
  };
  const field = omit(props, "revealed", "onRevealedChange");
  return (
    <K {...rootProps(field)}>
      <FieldShell label={props.label} description={props.description} error={props.error}>
        <div class="relative flex items-center">
          <K.Input
            ref={props.ref}
            type={revealed() ? "text" : "password"}
            placeholder={props.placeholder}
            aria-label={props["aria-label"]}
            autofocus={props.autofocus}
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            data-1p-ignore=""
            data-lpignore="true"
            onKeyDown={props.onKeyDown}
            class={cn(inputClass, "pr-9 font-mono text-[0.8rem]", props.inputClass)}
          />
          <button
            type="button"
            class="absolute right-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-sm text-fg-subtle rn-press [--rn-press-scale:0.92] hover:bg-hover hover:text-fg"
            aria-label="Show value"
            aria-pressed={revealed() ? "true" : "false"}
            disabled={props.disabled}
            onClick={toggle}
          >
            <Icon name={revealed() ? "eye-off" : "eye"} />
          </button>
        </div>
      </FieldShell>
    </K>
  );
}
