import { Button, Icon, toast } from "@runnel/ui";
import { createSignal, onCleanup, Show } from "solid-js";

/**
 * An icon button that copies text. The icon turns into a check for a moment, which is the
 * confirmation; there is no toast unless copying fails.
 */
export function CopyButton(props: { text: () => string; label: string; class?: string }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text());
    } catch {
      toast("Could not copy. Select the text instead.", { tone: "danger" });
      return;
    }
    setCopied(true);
    clearTimeout(timer);
    timer = setTimeout(() => setCopied(false), 1600);
  };
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={copied() ? "Copied" : props.label}
      class={props.class}
      onClick={() => void copy()}
    >
      <Show when={copied()} fallback={<Icon name="copy" size={14} class="rn-enter [--rn-i:0]" />}>
        <Icon name="check" size={14} class="rn-enter [--rn-i:0] text-success" />
      </Show>
      <span class="sr-only" aria-live="polite">
        {copied() ? "Copied" : ""}
      </span>
    </Button>
  );
}
