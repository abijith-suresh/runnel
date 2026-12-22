import { createMemo, createSignal, onCleanup, Show } from "solid-js";

/** As many names as fit on one line, then how many are left. */
export function Names(props: { names: readonly string[] }) {
  const [room, setRoom] = createSignal(0);
  const observer = new ResizeObserver(([entry]) => {
    // Every character of a monospace name is 0.6 em wide.
    if (entry)
      setRoom(
        entry.contentRect.width / (parseFloat(getComputedStyle(entry.target).fontSize) * 0.6)
      );
  });
  onCleanup(() => observer.disconnect());
  const shown = createMemo(() => {
    const { names } = props;
    let used = 0;
    let count = 0;
    for (const name of names) {
      used += name.length + (count ? 2 : 0);
      const left = names.length - count - 1;
      if (count && used + (left ? ` and ${left} more`.length : 0) > room()) break;
      count++;
    }
    return count;
  });
  return (
    <div
      ref={(el) => observer.observe(el)}
      title={props.names.join(", ")}
      class="flex font-mono text-mono whitespace-pre"
    >
      <span class="truncate">{props.names.slice(0, shown()).join(", ")}</span>
      <Show when={props.names.length - shown()}>
        {(left) => <span class="font-sans text-base text-fg-subtle"> and {left()} more</span>}
      </Show>
    </div>
  );
}
