import { Dialog as K } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { cn } from "./cn";
import { Icon, type IconName } from "./icon";
import { ListIndicator } from "./list-indicator";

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
  icon?: IconName;
  current?: boolean;
}

export interface AppShellProps {
  /** Usually <Wordmark />. */
  brand: JSX.Element;
  nav: NavItem[];
  /** Controls pinned to the bottom of the sidebar, such as a theme switch. */
  actions?: JSX.Element;
  children: JSX.Element;
}

/**
 * Links are keyed by address, so a new nav array (the current page changed) updates them in
 * place: keyboard focus stays on the link that was followed, and the indicator slides. In the
 * collapsed rail a link shows only its icon; the label stays as its accessible name and its
 * tooltip.
 */
function NavList(props: { items: NavItem[]; collapsed?: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" class="relative flex flex-col gap-px px-2">
      <ListIndicator index={props.items.findIndex((item) => item.current)} class="inset-x-2" />
      <For each={props.items} keyed={(item) => item.href}>
        {(item) => (
          <a
            href={item().href}
            aria-current={item().current ? "page" : undefined}
            title={props.collapsed ? item().label : undefined}
            onClick={() => props.onNavigate?.()}
            class={cn(
              "relative flex h-8 items-center gap-2.5 rounded-md px-2 text-base text-fg-muted transition-colors hover:bg-hover hover:text-fg aria-[current=page]:font-medium aria-[current=page]:text-fg",
              props.collapsed && "justify-center"
            )}
          >
            <Show when={item().icon}>{(name) => <Icon name={name()} />}</Show>
            <span class={cn(props.collapsed && "sr-only")}>{item().label}</span>
          </a>
        )}
      </For>
    </nav>
  );
}

function SidebarBody(
  props: AppShellProps & { collapsed?: boolean; toggle?: JSX.Element; onNavigate?: () => void }
) {
  return (
    <>
      <div
        class={cn(
          "flex h-topbar shrink-0 items-center gap-2",
          props.collapsed ? "justify-center px-2" : "justify-between pr-2 pl-4"
        )}
      >
        <Show when={!props.collapsed}>{props.brand}</Show>
        {props.toggle}
      </div>
      <div class="flex-1 overflow-y-auto py-2">
        <NavList items={props.nav} collapsed={props.collapsed} onNavigate={props.onNavigate} />
      </div>
      <Show when={props.actions && !props.collapsed}>
        <div class="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
          {props.actions}
        </div>
      </Show>
    </>
  );
}

/**
 * Full-width page frame. From the md breakpoint up: a sidebar with the brand, the main
 * navigation and an actions slot, next to the page. Its button collapses it to an icon rail
 * for more room and expands it again; the choice lasts while the shell is mounted. Below md:
 * a top bar whose menu button opens the same sidebar as a drawer.
 */
export function AppShell(props: AppShellProps) {
  const [open, setOpen] = createSignal(false);
  const [collapsed, setCollapsed] = createSignal(false);
  return (
    <div
      class={cn(
        "min-h-dvh md:grid",
        collapsed()
          ? "md:grid-cols-[var(--rn-rail)_minmax(0,1fr)]"
          : "md:grid-cols-[var(--rn-sidebar)_minmax(0,1fr)]"
      )}
    >
      <a
        href="#main"
        class="sr-only z-50 rounded-md bg-primary px-3 py-1.5 text-primary-fg focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>

      <aside
        id="sidebar"
        data-collapsed={collapsed() ? "" : undefined}
        class="sticky top-0 hidden h-dvh flex-col border-r border-line bg-surface md:flex"
      >
        <SidebarBody
          {...props}
          collapsed={collapsed()}
          toggle={
            <button
              type="button"
              aria-label={collapsed() ? "Expand sidebar" : "Collapse sidebar"}
              aria-controls="sidebar"
              title={collapsed() ? "Expand sidebar" : "Collapse sidebar"}
              onClick={() => setCollapsed(!collapsed())}
              class="inline-flex size-control shrink-0 cursor-pointer items-center justify-center rounded-md text-fg-muted rn-press [--rn-press-scale:0.92] hover:bg-hover hover:text-fg"
            >
              <Icon name="sidebar" />
            </button>
          }
        />
      </aside>

      <header class="sticky top-0 z-40 flex h-topbar items-center gap-2 border-b border-line bg-bg/85 px-2 backdrop-blur-md md:hidden">
        <K open={open()} onOpenChange={setOpen}>
          <K.Trigger
            aria-label="Open navigation"
            class="inline-flex size-control cursor-pointer items-center justify-center rounded-md text-fg-muted rn-press [--rn-press-scale:0.92] hover:bg-hover hover:text-fg"
          >
            <Icon name="menu" />
          </K.Trigger>
          <K.Portal>
            <K.Overlay class="fixed inset-0 z-50 bg-overlay rn-overlay" />
            <K.Content class="fixed inset-y-0 left-0 z-50 flex w-[min(var(--rn-sidebar),85vw)] flex-col overscroll-contain border-r border-line bg-surface shadow-dialog outline-none rn-drawer">
              <K.Title class="sr-only">Navigation</K.Title>
              <SidebarBody {...props} onNavigate={() => setOpen(false)} />
            </K.Content>
          </K.Portal>
        </K>
        {props.brand}
      </header>

      <main id="main" tabindex="-1" class="min-w-0 outline-none">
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
    <header class="flex min-h-control flex-wrap items-end justify-between gap-x-6 gap-y-3">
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
