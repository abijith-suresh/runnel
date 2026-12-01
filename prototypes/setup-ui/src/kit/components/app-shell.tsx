import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { cn } from "./cn";

/** The Runnel mark and name. */
export function Wordmark(props: { href?: string; class?: string }) {
  return (
    <a
      href={props.href ?? "/"}
      translate="no"
      class={cn(
        "inline-flex h-8 items-center gap-2 rounded-md pr-1 font-mono text-md font-semibold tracking-tight text-fg",
        props.class
      )}
    >
      <svg
        viewBox="0 0 24 16"
        width="22"
        height="14"
        fill="none"
        stroke="var(--rn-accent)"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M1.5 4.5h6c3 0 3 7 6 7h9" />
      </svg>
      <span>runnel</span>
    </a>
  );
}

export interface NavItem {
  href: string;
  label: string;
  current?: boolean;
}

export interface AppShellProps {
  /** Usually <Wordmark />. */
  brand: JSX.Element;
  nav: NavItem[];
  /** Controls at the right end of the top bar. */
  actions?: JSX.Element;
  children: JSX.Element;
}

/**
 * Full-width page frame: a sticky top bar with the brand, the main navigation and a slot
 * for actions, then the page. No sidebar and no maximum width.
 */
export function AppShell(props: AppShellProps) {
  return (
    <div class="flex min-h-dvh flex-col">
      <a
        href="#main"
        class="sr-only z-50 rounded-md bg-primary px-3 py-1.5 text-primary-fg focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header class="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur-md">
        <div class="flex h-topbar items-center gap-3 px-3 sm:gap-6 sm:px-6">
          {props.brand}
          <nav aria-label="Main" class="flex h-full min-w-0 items-stretch">
            <For each={props.nav}>
              {(item) => (
                <a
                  href={item.href}
                  aria-current={item.current ? "page" : undefined}
                  class="relative inline-flex items-center px-2 text-base text-fg-muted transition-colors hover:text-fg aria-[current=page]:text-fg sm:px-3"
                >
                  <span class="rounded-md px-1 py-1">{item.label}</span>
                  <Show when={item.current}>
                    <span
                      aria-hidden="true"
                      class="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-fg sm:inset-x-3"
                    />
                  </Show>
                </a>
              )}
            </For>
          </nav>
          <Show when={props.actions}>
            <div class="ml-auto flex items-center gap-2">{props.actions}</div>
          </Show>
        </div>
      </header>
      <main id="main" tabindex="-1" class="flex-1 outline-none">
        {props.children}
      </main>
    </div>
  );
}

export interface PageProps {
  children: JSX.Element;
  class?: string;
}

/** Page content with the shell's gutters. Full width. */
export function Page(props: PageProps) {
  return (
    <div class={cn("flex flex-col gap-6 px-4 py-6 sm:px-6", props.class)}>{props.children}</div>
  );
}

export interface PageHeaderProps {
  title: JSX.Element;
  /** A line above the title, such as a breadcrumb. */
  eyebrow?: JSX.Element;
  /** A line under the title, such as provider and host. */
  meta?: JSX.Element;
  actions?: JSX.Element;
  /** Render the title in monospace (names). */
  mono?: boolean;
}

export function PageHeader(props: PageHeaderProps) {
  return (
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <Show when={props.eyebrow}>
          <div class="text-sm text-fg-subtle">{props.eyebrow}</div>
        </Show>
        <h1
          class={cn(
            "truncate text-xl font-semibold tracking-tight text-fg",
            props.mono && "font-mono tracking-normal"
          )}
        >
          {props.title}
        </h1>
        <Show when={props.meta}>
          <div class="text-sm text-fg-muted">{props.meta}</div>
        </Show>
      </div>
      <Show when={props.actions}>
        <div class="flex items-center gap-2">{props.actions}</div>
      </Show>
    </header>
  );
}
