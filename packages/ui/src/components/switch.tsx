import { Switch as K } from "@kobalte/core/switch";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  "aria-label": string;
}

/** Turns one thing on or off at once. */
export function Switch(props: SwitchProps) {
  return (
    <K checked={props.checked} onChange={props.onChange} class="relative inline-flex">
      <K.Input aria-label={props["aria-label"]} class="peer" />
      <K.Control class="inline-flex h-5 w-9 cursor-pointer items-center rounded-full bg-line-strong p-0.5 transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent data-checked:bg-primary">
        <K.Thumb class="size-4 rounded-full bg-bg transition-transform duration-(--rn-spring-fast-duration) ease-spring-fast data-checked:translate-x-4" />
      </K.Control>
    </K>
  );
}
