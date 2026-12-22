import "./gallery.css";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import {
  AppShell,
  Button,
  Combobox,
  Dialog,
  DropdownMenu,
  EmptyState,
  Icon,
  InlineError,
  Page,
  PageHeader,
  Panel,
  PanelRow,
  SecretField,
  SegmentedControl,
  Select,
  Switch,
  Table,
  TBody,
  TD,
  TextField,
  TH,
  THead,
  Toaster,
  TR,
  toast,
  Wordmark,
} from "../src/index";

type Theme = "system" | "dark" | "light";

function readTheme(): Theme {
  const t = document.documentElement.getAttribute("data-theme");
  return t === "light" || t === "dark" ? t : "system";
}

function Section(props: { title: string; id: string; wide?: boolean; children: JSX.Element }) {
  return (
    <Panel aria-labelledby={props.id} class={props.wide ? "lg:col-span-2" : undefined}>
      <h2
        id={props.id}
        class="flex h-11 items-center border-b border-line px-4 text-base font-medium text-fg"
      >
        {props.title}
      </h2>
      <div class="flex flex-col gap-4 p-4">{props.children}</div>
    </Panel>
  );
}

function Row(props: { children: JSX.Element }) {
  return <div class="flex flex-wrap items-center gap-2">{props.children}</div>;
}

const swatches = [
  ["bg", "--rn-bg"],
  ["surface", "--rn-surface"],
  ["raised", "--rn-raised"],
  ["line", "--rn-line"],
  ["line-strong", "--rn-line-strong"],
  ["fg", "--rn-fg"],
  ["fg-muted", "--rn-fg-muted"],
  ["fg-subtle", "--rn-fg-subtle"],
  ["accent", "--rn-accent"],
  ["success", "--rn-success"],
  ["danger", "--rn-danger"],
] as const;

const typeScale = [
  ["xl · 20", "text-xl font-semibold tracking-tight"],
  ["lg · 16", "text-lg font-medium"],
  ["md · 14", "text-md"],
  ["base · 13", "text-base"],
  ["mono · 12.8", "font-mono text-mono"],
  ["sm · 12", "text-sm text-fg-muted"],
  ["xs · 11", "text-xs text-fg-subtle"],
] as const;

const failure = "Can't read or save Runnel's catalog.json. Check its path and permissions.";

const connections = [
  { env: "work", name: "atlas-main", host: "main-cluster.x7k2p.mongodb.net" },
  { env: "personal", name: "local", host: "localhost:27017" },
  { env: "personal", name: "cluster0", host: "cluster0.qm3fz.mongodb.net" },
  { env: "staging", name: "reports", host: "reports.k1d9a.mongodb.net" },
] as const;

function Gallery() {
  const [theme, setTheme] = createSignal<Theme>(readTheme());
  const applyTheme = (next: string) => {
    const t: Theme = next === "light" || next === "dark" ? next : "system";
    setTheme(t);
    document.documentElement.setAttribute("data-theme", t);
    try {
      localStorage.setItem("rn-gallery-theme", t);
    } catch {
      // Storage can be unavailable; the choice then lasts for this page only.
    }
  };

  const [name, setName] = createSignal("atlas-main");
  const [secret, setSecret] = createSignal("");
  const [env, setEnv] = createSignal<string | null>("work");
  const [newEnv, setNewEnv] = createSignal("work");
  const [on, setOn] = createSignal(true);
  const [renameOpen, setRenameOpen] = createSignal(false);
  const [removeOpen, setRemoveOpen] = createSignal(false);
  const [rename, setRename] = createSignal("atlas-main");
  const [replay, setReplay] = createSignal(1);

  return (
    <AppShell
      brand={<Wordmark href="#" />}
      nav={[
        { href: "#", label: "Components", icon: "database", current: true },
        { href: "#tokens", label: "Tokens", icon: "settings" },
      ]}
      footer={
        <SegmentedControl
          aria-label="Theme"
          value={theme()}
          onChange={applyTheme}
          options={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      }
    >
      <Page>
        <PageHeader title="UI kit" />

        <div class="grid gap-4 lg:grid-cols-2">
          <Section title="Button" id="s-button">
            <Row>
              <Button variant="primary">
                <Icon name="plus" size={14} />
                Add connection
              </Button>
              <Button>Copy</Button>
              <Button variant="ghost">Rename</Button>
              <Button variant="danger">Remove</Button>
            </Row>
            <Row>
              <Button variant="primary" size="sm">
                Save
              </Button>
              <Button size="sm">Count</Button>
              <Button variant="ghost" size="sm">
                Cancel
              </Button>
              <Button size="icon-sm" aria-label="More actions">
                <Icon name="more" />
              </Button>
              <Button disabled>Checking…</Button>
            </Row>
          </Section>

          <Section title="Input" id="s-input">
            <div class="grid gap-4 sm:grid-cols-2">
              <TextField label="Name" mono value={name()} onChange={setName} />
              <TextField
                label="Stop when idle for"
                type="number"
                mono
                defaultValue="30"
                suffix="min"
              />
              <TextField
                label="Environment"
                mono
                defaultValue="work env"
                error="Use up to 64 letters, digits, dashes and underscores."
              />
              <SecretField
                label="Connection string"
                value={secret() || "mongodb+srv://app:s3cr3t@main-cluster.x7k2p.mongodb.net/app"}
                onChange={setSecret}
              />
            </div>
          </Section>

          <Section title="Combobox" id="s-combobox">
            <Combobox
              label="Environment"
              newLabel="New environment"
              value={newEnv()}
              onChange={setNewEnv}
              options={["personal", "work"]}
            />
          </Section>

          <Section title="Select" id="s-select">
            <div class="grid gap-4 sm:grid-cols-2">
              <Select
                label="Environment"
                mono
                value={env()}
                onChange={setEnv}
                options={[
                  { value: "work", label: "work" },
                  { value: "personal", label: "personal" },
                  { value: "staging", label: "staging" },
                ]}
              />
              <Select
                label="Connection"
                mono
                placeholder="Choose a connection"
                options={[
                  { value: "local", label: "local" },
                  { value: "cluster0", label: "cluster0" },
                ]}
              />
            </div>
          </Section>

          <Section title="Segmented control and switch" id="s-segmented">
            <Row>
              <SegmentedControl
                aria-label="Theme"
                value={theme()}
                onChange={applyTheme}
                options={[
                  { value: "system", label: "System" },
                  { value: "light", label: "Light" },
                  { value: "dark", label: "Dark" },
                ]}
              />
              <Switch aria-label="Keep history" checked={on()} onChange={setOn} />
            </Row>
          </Section>

          <Section title="Table and dropdown menu" id="s-table" wide>
            <div class="-mx-4 -my-4">
              <Table>
                <THead>
                  <TR>
                    <TH>Name</TH>
                    <TH class="hidden sm:table-cell">Host</TH>
                    <TH class="w-12">
                      <span class="sr-only">Actions</span>
                    </TH>
                  </TR>
                </THead>
                <TBody>
                  <For each={connections}>
                    {(c) => (
                      <TR interactive>
                        <TD>
                          <span class="font-mono text-mono">
                            <span class="text-fg-subtle">{c.env} / </span>
                            {c.name}
                          </span>
                        </TD>
                        <TD class="hidden text-fg-muted sm:table-cell">
                          <span class="font-mono text-mono">{c.host}</span>
                        </TD>
                        <TD class="text-right">
                          <DropdownMenu
                            aria-label={`Actions for ${c.name}`}
                            trigger={<Icon name="more" />}
                            items={[
                              { label: "Rename", onSelect: () => setRenameOpen(true) },
                              {
                                label: "Remove",
                                danger: true,
                                separated: true,
                                onSelect: () => setRemoveOpen(true),
                              },
                            ]}
                          />
                        </TD>
                      </TR>
                    )}
                  </For>
                </TBody>
              </Table>
            </div>
          </Section>

          <Section title="Dialog and toast" id="s-dialog">
            <Row>
              <Button onClick={() => setRenameOpen(true)}>Rename…</Button>
              <Button variant="danger" onClick={() => setRemoveOpen(true)}>
                Remove…
              </Button>
              <Button onClick={() => toast("Connection string replaced")}>Toast</Button>
              <Button onClick={() => toast(failure, { tone: "danger" })}>Error toast</Button>
            </Row>
          </Section>

          <Section title="Motion" id="s-motion">
            <Row>
              <Button size="sm" onClick={() => setReplay((n) => n + 1)}>
                Replay
              </Button>
              <span class="text-sm text-fg-subtle">rn-enter with --rn-i, then rn-skeleton</span>
            </Row>
            <Show when={replay()} keyed>
              <ul class="flex flex-col gap-1 font-mono text-mono text-fg">
                <For each={["app", "identity", "billing", "events"]}>
                  {(name, i) => (
                    <li class="rn-enter" style={{ "--rn-i": i() }}>
                      {name}
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <div class="flex flex-col gap-2" aria-hidden="true">
              <div class="rn-skeleton h-4 w-2/3" />
              <div class="rn-skeleton h-4 w-1/2" />
            </div>
          </Section>

          <Section title="Panel and inline error" id="s-panel">
            <div class="-mx-4 -my-4">
              <PanelRow>
                <span>Keep history</span>
                <Switch aria-label="Keep history" checked={on()} onChange={setOn} />
              </PanelRow>
              <PanelRow>
                <InlineError>{failure}</InlineError>
              </PanelRow>
            </div>
          </Section>

          <Section title="Empty state" id="s-empty">
            <EmptyState
              icon="database"
              title="No connections"
              action={
                <Button variant="primary" size="sm">
                  <Icon name="plus" size={14} />
                  Add connection
                </Button>
              }
            />
          </Section>

          <Section title="Colour" id="tokens" wide>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
              <For each={swatches}>
                {([label, token]) => (
                  <div class="flex items-center gap-2">
                    <span
                      class="size-7 shrink-0 rounded-md border border-line"
                      style={{ background: `var(${token})` }}
                    />
                    <span class="font-mono text-xs text-fg-muted">{label}</span>
                  </div>
                )}
              </For>
            </div>
          </Section>

          <Section title="Type" id="s-type" wide>
            <div class="grid gap-x-8 gap-y-2 lg:grid-cols-2">
              <div class="flex flex-col gap-2">
                <For each={typeScale}>
                  {([label, cls]) => (
                    <div class="flex items-baseline gap-4">
                      <span class="w-20 shrink-0 font-mono text-xs text-fg-subtle">{label}</span>
                      <span class={`truncate ${cls}`}>Connections and environments</span>
                    </div>
                  )}
                </For>
              </div>
              <div class="flex flex-col gap-2 font-mono text-mono">
                <span class="text-fg-subtle">Geist Mono</span>
                <span>runnel find -e work -d app users</span>
                <span class="text-fg-muted">main-cluster.x7k2p.mongodb.net</span>
                <span class="text-fg-muted">0123456789 {"{ } [ ] ( ) => !== ||"}</span>
              </div>
            </div>
          </Section>
        </div>
      </Page>

      <Dialog
        open={renameOpen()}
        onOpenChange={setRenameOpen}
        title="Rename connection"
        onSubmit={() => {
          setRenameOpen(false);
          toast(`Renamed to ${rename()}`);
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit">
              Rename
            </Button>
          </>
        }
      >
        <TextField label="Name" mono value={rename()} onChange={setRename} />
      </Dialog>

      <Dialog
        open={removeOpen()}
        onOpenChange={setRemoveOpen}
        title="Remove personal / cluster0?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoveOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setRemoveOpen(false);
                toast("Removed cluster0");
              }}
            >
              Remove
            </Button>
          </>
        }
      >
        <p>Its connection string is deleted from this computer.</p>
      </Dialog>

      <Toaster />
    </AppShell>
  );
}

const root = document.getElementById("root");
if (root) render(() => <Gallery />, root);
