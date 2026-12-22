import { TextField as K } from "@kobalte/core/text-field";
import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";
import { cn } from "./cn";
import { Icon } from "./icon";
import { InlineError } from "./inline-error";

export const inputClass =
  "h-control w-full min-w-0 rounded-md border border-line-strong bg-bg px-2.5 text-base text-fg outline-none transition-[border-color] placeholder:text-fg-subtle hover:border-fg-subtle focus-visible:border-accent focus-visible:shadow-[0_0_0_3px_var(--rn-accent-soft)] disabled:opacity-50 data-invalid:border-danger data-invalid:focus-visible:shadow-[0_0_0_3px_var(--rn-danger-soft)]";

export const labelClass = "text-sm font-medium text-fg-muted";

interface FieldProps {
  /** Leave out only when a `label for` elsewhere names the field by its id. */
  label?: string;
  /** Shown, and marks the field invalid, when set. */
  error?: string | null | false;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  class?: string;
  ref?: (el: HTMLInputElement) => void;
}

export interface TextFieldProps extends FieldProps {
  id?: string;
  "aria-describedby"?: string;
  type?: "text" | "number";
  min?: number;
  max?: number;
  /** Render the value in monospace: names, hosts, queries. */
  mono?: boolean;
  autofocus?: boolean;
  /** Content inside the right edge of the input, such as a unit. */
  suffix?: string;
  /** The value once the person is done with it: on Enter or when focus leaves. */
  onCommit?: (value: string) => void;
  onKeyDown?: JSX.EventHandler<HTMLInputElement, KeyboardEvent>;
}

function Field(props: FieldProps & { children: JSX.Element }) {
  return (
    <K
      class={cn("flex flex-col gap-1.5", props.class)}
      value={props.value}
      defaultValue={props.defaultValue}
      onChange={props.onChange}
      readOnly={props.readOnly}
      validationState={props.error ? "invalid" : "valid"}
    >
      <Show when={props.label}>
        <K.Label class={labelClass}>{props.label}</K.Label>
      </Show>
      <div class="relative flex items-center">{props.children}</div>
      <K.ErrorMessage as={InlineError}>{props.error}</K.ErrorMessage>
    </K>
  );
}

/** A labelled single-line input. */
export function TextField(props: TextFieldProps) {
  return (
    <Field {...props}>
      <K.Input
        ref={props.ref}
        id={props.id}
        aria-describedby={props["aria-describedby"]}
        type={props.type ?? "text"}
        inputmode={props.type === "number" ? "decimal" : undefined}
        step={props.type === "number" ? "any" : undefined}
        min={props.min}
        max={props.max}
        autofocus={props.autofocus}
        autocomplete="off"
        spellcheck="false"
        onKeyDown={props.onKeyDown}
        onChange={(event: Event & { currentTarget: HTMLInputElement }) =>
          props.onCommit?.(event.currentTarget.value)
        }
        class={cn(inputClass, props.mono && "font-mono text-mono", props.suffix && "pr-16")}
      />
      <Show when={props.suffix}>
        <span class="pointer-events-none absolute right-2.5 text-sm text-fg-subtle">
          {props.suffix}
        </span>
      </Show>
    </Field>
  );
}

/**
 * A masked input for secrets such as connection strings. The value is hidden until the
 * user asks to see it; the toggle is a real button with a stateful label.
 */
export function SecretField(props: FieldProps) {
  const [revealed, setRevealed] = createSignal(false);
  return (
    <Field {...props}>
      <K.Input
        ref={props.ref}
        type={revealed() ? "text" : "password"}
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        data-1p-ignore=""
        data-lpignore="true"
        class={cn(inputClass, "pr-9 font-mono text-mono")}
      />
      <button
        type="button"
        class="absolute right-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-sm text-fg-subtle rn-press [--rn-press-scale:0.92] hover:bg-hover hover:text-fg"
        aria-label="Show value"
        aria-pressed={revealed() ? "true" : "false"}
        onClick={() => setRevealed(!revealed())}
      >
        <Icon name={revealed() ? "eye-off" : "eye"} />
      </button>
    </Field>
  );
}
