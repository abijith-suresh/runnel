import "./gallery.css";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import {
  AppShell,
  Badge,
  Button,
  ButtonLink,
  ChoiceChips,
  Dialog,
  DropdownMenu,
  EmptyState,
  Icon,
  Page,
  PageHeader,
  Panel,
  PanelHeader,
  PanelRow,
  SecretField,
  SegmentedControl,
  Select,
  Status,
  Table,
  Tabs,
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
      <PanelHeader id={props.id} title={props.title} />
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
  ["warning", "--rn-warning"],
] as const;

const typeScale = [
  ["2xl · 24", "text-2xl font-semibold tracking-tight"],
  ["xl · 20", "text-xl font-semibold tracking-tight"],
  ["lg · 16", "text-lg font-medium"],
  ["md · 14", "text-md"],
  ["base · 13", "text-base"],
  ["sm · 12", "text-sm text-fg-muted"],
  ["xs · 11", "text-xs text-fg-subtle"],
] as const;

const connections = [
  { env: "work", name: "atlas-main", host: "main-cluster.x7k2p.mongodb.net", status: "ok" },
  { env: "personal", name: "local", host: "localhost:27017", status: "ok" },
  { env: "personal", name: "cluster0", host: "cluster0.qm3fz.mongodb.net", status: "error" },
  { env: "staging", name: "reports", host: "reports.k1d9a.mongodb.net", status: "pending" },
] as const;

const statusLabel = { ok: "OK", error: "Failed", pending: "Testing…", idle: "Not tested" };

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
  const [chip, setChip] = createSignal("work");
  const [mode, setMode] = createSignal("system");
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
      actions={
        <SegmentedControl
          aria-label="Theme"
          value={theme()}
          onChange={applyTheme}
          options={(
            [
              ["system", "monitor", "System"],
              ["dark", "moon", "Dark"],
              ["light", "sun", "Light"],
            ] as const
          ).map(([value, icon, text]) => ({
            value,
            label: (
              <>
                <Icon name={icon} size={14} />
                <span class="sr-only">{text}</span>
              </>
            ),
          }))}
        />
      }
    >
      <Page>
        <PageHeader
          title="UI kit"
          meta={<span class="font-mono">@runnel/ui · {theme()}</span>}
          actions={
            <ButtonLink href="#tokens" variant="secondary">
              Tokens
            </ButtonLink>
          }
        />

        <div class="grid gap-4 lg:grid-cols-2">
          <Section title="Button" id="s-button">
            <Row>
              <Button variant="primary">
                <Icon name="plus" size={14} />
                Add connection
              </Button>
              <Button>Test</Button>
              <Button variant="ghost">Rename</Button>
              <Button variant="danger">Remove</Button>
            </Row>
            <Row>
              <Button variant="primary" size="sm">
                Save
              </Button>
              <Button size="sm">Replace credential</Button>
              <Button variant="ghost" size="sm">
                Cancel
              </Button>
              <Button size="icon-sm" aria-label="More actions">
                <Icon name="more" />
              </Button>
              <Button disabled>Testing…</Button>
            </Row>
          </Section>

          <Section title="Input" id="s-input">
            <div class="grid gap-4 sm:grid-cols-2">
              <TextField label="Name" mono value={name()} onChange={setName} />
              <TextField
                label="Close idle pools after"
                type="number"
                mono
                defaultValue="5"
                suffix="min"
              />
              <TextField
                label="Environment"
                mono
                defaultValue="Work"
                error="Use lowercase letters, digits and dashes."
              />
              <SecretField
                label="Connection string"
                placeholder="mongodb+srv://…"
                value={secret() || "mongodb+srv://app:s3cr3t@main-cluster.x7k2p.mongodb.net/app"}
                onChange={setSecret}
              />
            </div>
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

          <Section title="Choice chips and segmented control" id="s-chips">
            <ChoiceChips
              label="Environment"
              value={chip()}
              onChange={setChip}
              options={[
                { value: "work", label: "work", mono: true },
                { value: "personal", label: "personal", mono: true },
                {
                  value: "new",
                  label: (
                    <>
                      <Icon name="plus" size={14} />
                      New
                    </>
                  ),
                },
              ]}
            />
            <SegmentedControl
              label="Theme"
              value={mode()}
              onChange={setMode}
              options={[
                { value: "system", label: "System" },
                { value: "dark", label: "Dark" },
                { value: "light", label: "Light" },
              ]}
            />
          </Section>

          <Section title="Table, status and dropdown menu" id="s-table" wide>
            <div class="-mx-4 -my-4">
              <Table>
                <THead>
                  <TR>
                    <TH>Name</TH>
                    <TH class="hidden sm:table-cell">Provider · host</TH>
                    <TH>Status</TH>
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
                          <span class="font-mono text-[0.8rem]">
                            <span class="text-fg-subtle">{c.env} / </span>
                            {c.name}
                          </span>
                        </TD>
                        <TD class="hidden text-fg-muted sm:table-cell">
                          MongoDB · <span class="font-mono text-[0.8rem]">{c.host}</span>
                        </TD>
                        <TD>
                          <Status status={c.status}>{statusLabel[c.status]}</Status>
                        </TD>
                        <TD class="text-right">
                          <DropdownMenu
                            aria-label={`Actions for ${c.name}`}
                            trigger={<Icon name="more" />}
                            items={[
                              { label: "Test", onSelect: () => toast(`${c.name}: OK`) },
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

          <Section title="Badge and status" id="s-badge">
            <Row>
              <Badge>MongoDB</Badge>
              <Badge tone="accent">new</Badge>
              <Badge tone="success">ok</Badge>
              <Badge tone="warning">truncated</Badge>
              <Badge tone="danger" mono>
                AUTH_FAILED
              </Badge>
            </Row>
            <Row>
              <Status status="ok">OK</Status>
              <Status status="error">Failed</Status>
              <Status status="pending">Testing…</Status>
              <Status status="idle">Not tested</Status>
            </Row>
          </Section>

          <Section title="Tabs" id="s-tabs">
            <Tabs
              aria-label="Connection"
              items={[
                {
                  value: "databases",
                  label: "Databases",
                  content: (
                    <ul class="font-mono text-[0.8rem] text-fg">
                      <li>app</li>
                      <li>identity</li>
                    </ul>
                  ),
                },
                {
                  value: "activity",
                  label: "Activity",
                  content: <p class="text-fg-muted">12 operations today.</p>,
                },
                { value: "settings", label: "Settings", content: <p>Settings</p>, disabled: true },
              ]}
            />
          </Section>

          <Section title="Dialog and toast" id="s-dialog">
            <Row>
              <Button onClick={() => setRenameOpen(true)}>Rename…</Button>
              <Button variant="danger" onClick={() => setRemoveOpen(true)}>
                Remove…
              </Button>
              <Button onClick={() => toast("Connection saved")}>Toast</Button>
              <Button
                onClick={() =>
                  toast("Removed cluster0", { action: { label: "Undo", onClick: () => {} } })
                }
              >
                Toast with undo
              </Button>
              <Button onClick={() => toast("AUTH_FAILED", { tone: "danger" })}>Error toast</Button>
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
              <ul class="flex flex-col gap-1 font-mono text-[0.8rem] text-fg">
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

          <Section title="Panel" id="s-panel">
            <div class="-mx-4 -my-4">
              <PanelRow>
                <Status status="ok">OK</Status>
                <Button size="sm">Test</Button>
              </PanelRow>
              <PanelRow>
                <span>Credential</span>
                <Button size="sm">Replace credential</Button>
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
              <div class="flex flex-col gap-2 font-mono text-[0.8rem]">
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
        <p>Its saved credential is deleted.</p>
      </Dialog>

      <Toaster />
    </AppShell>
  );
}

const root = document.getElementById("root");
if (root) render(() => <Gallery />, root);
