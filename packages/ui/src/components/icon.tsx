import type { JSX } from "@solidjs/web";
import { cn } from "./cn";

const paths = {
  plus: () => <path d="M8 3.5v9M3.5 8h9" />,
  check: () => <path d="m3.5 8.5 3 3 6-7" />,
  x: () => <path d="m4.5 4.5 7 7m0-7-7 7" />,
  "chevron-down": () => <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />,
  "chevron-right": () => <path d="m6.5 4.5 3.5 3.5-3.5 3.5" />,
  "arrow-left": () => <path d="M12.5 8h-9m4-4-4 4 4 4" />,
  copy: () => (
    <>
      <rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.5" />
      <path d="M10.75 5.25v-1.5a1.5 1.5 0 0 0-1.5-1.5h-5.5a1.5 1.5 0 0 0-1.5 1.5v5.5a1.5 1.5 0 0 0 1.5 1.5h1.5" />
    </>
  ),
  eye: () => (
    <>
      <path d="M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z" />
      <circle cx="8" cy="8" r="1.75" />
    </>
  ),
  "eye-off": () => (
    <path d="m2.5 2.5 11 11M6.6 3.9A6 6 0 0 1 8 3.75c4 0 6.25 4.25 6.25 4.25a11 11 0 0 1-1.6 2.1M4.3 5.1C2.6 6.2 1.75 8 1.75 8S4 12.25 8 12.25c1 0 1.9-.25 2.7-.65M6.75 6.8a1.75 1.75 0 0 0 2.45 2.45" />
  ),
  more: () => (
    <>
      <circle cx="3.5" cy="8" r=".9" fill="currentColor" />
      <circle cx="8" cy="8" r=".9" fill="currentColor" />
      <circle cx="12.5" cy="8" r=".9" fill="currentColor" />
    </>
  ),
  database: () => (
    <>
      <ellipse cx="8" cy="3.75" rx="5" ry="1.75" />
      <path d="M3 3.75v8.5c0 .97 2.24 1.75 5 1.75s5-.78 5-1.75v-8.5M3 8c0 .97 2.24 1.75 5 1.75S13 8.97 13 8" />
    </>
  ),
  search: () => (
    <path d="m13.5 13.5-3.2-3.2M11.25 7a4.25 4.25 0 1 1-8.5 0 4.25 4.25 0 0 1 8.5 0Z" />
  ),
  sun: () => (
    <path d="M8 1.75v1.5m0 9.5v1.5M1.75 8h1.5m9.5 0h1.5M3.6 3.6l1.05 1.05m6.7 6.7 1.05 1.05m0-8.8-1.05 1.05m-6.7 6.7L3.6 12.4M10.75 8a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z" />
  ),
  moon: () => <path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85Z" />,
  sidebar: () => (
    <>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
      <path d="M6.25 2.75v10.5" />
    </>
  ),
  menu: () => <path d="M2.75 4.5h10.5M2.75 8h10.5M2.75 11.5h10.5" />,
  activity: () => <path d="M1.75 8h2.5l2-4.5 3.5 9 2-4.5h2.5" />,
  settings: () => (
    <>
      <path d="M2.75 4.5h6.5m3 0h1m-10.5 7h1m3 0h6.5" />
      <circle cx="10.75" cy="4.5" r="1.5" />
      <circle cx="5.25" cy="11.5" r="1.5" />
    </>
  ),
  monitor: () => (
    <>
      <rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.25" />
      <path d="M5.75 13.75h4.5M8 11.25v2.5" />
    </>
  ),
  alert: () => (
    <path d="M8 5.5v3m0 2.25h.01M14.25 8a6.25 6.25 0 1 1-12.5 0 6.25 6.25 0 0 1 12.5 0Z" />
  ),
} satisfies Record<string, () => JSX.Element>;

export type IconName = keyof typeof paths;

export interface IconProps {
  name: IconName;
  /** Pixel size. Defaults to 16. */
  size?: number;
  class?: string;
}

/** A 16px line icon. Decorative: label the control that holds it instead. */
export function Icon(props: IconProps) {
  return (
    <svg
      class={cn("shrink-0", props.class)}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {paths[props.name]()}
    </svg>
  );
}
