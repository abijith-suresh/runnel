import {
  Button,
  ButtonLink,
  cn,
  EmptyState,
  Icon,
  Page,
  PageHeader,
  Panel,
  PanelRow,
  Status,
} from "@runnel/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { setDialog } from "../dialogs";
import {
  connectionStatus,
  enter,
  findConnection,
  providerLabel,
  runTest,
  statusLabel,
  userDatabases,
} from "../model";
import { href } from "../router";

function Crumbs(props: { env: string }) {
  return (
    <nav aria-label="Breadcrumb" class="flex items-center gap-1.5">
      <a href={href.overview()} class="inline-flex items-center gap-1 hover:text-fg">
        <Icon name="arrow-left" size={14} />
        Connections
      </a>
      <span aria-hidden="true">/</span>
      <span class="truncate font-mono">{props.env}</span>
    </nav>
  );
}

function Field(props: {
  label: string;
  /** Stagger step as the panel enters. */
  step: number;
  children?: JSX.Element;
  action?: JSX.Element;
}) {
  return (
    <PanelRow class={cn("flex-nowrap items-start", enter(props.step))}>
      <div class="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
        <span class="w-28 shrink-0 text-fg-muted">{props.label}</span>
        <Show when={props.children}>
          <div class="min-w-0">{props.children}</div>
        </Show>
      </div>
      <Show when={props.action}>
        <div class="shrink-0">{props.action}</div>
      </Show>
    </PanelRow>
  );
}

export function ConnectionView(props: { env: string; conn: string }) {
  const found = createMemo(() => findConnection(props.env, props.conn));
  const status = () => {
    const f = found();
    return f ? connectionStatus(props.env, f.connection) : "idle";
  };
  return (
    <Show
      when={found()}
      fallback={
        <Page>
          <PageHeader eyebrow={<Crumbs env={props.env} />} title={props.conn} mono />
          <EmptyState
            title="No such connection"
            description="It may have been renamed or removed, here or from a terminal."
            action={<ButtonLink href={href.overview()}>Back to connections</ButtonLink>}
          />
        </Page>
      }
    >
      {(f) => (
        <Page>
          <PageHeader
            eyebrow={<Crumbs env={props.env} />}
            title={props.conn}
            mono
            meta={
              <>
                {providerLabel(f().connection.provider)}
                <Show when={f().connection.host}>
                  {(host) => (
                    <>
                      {" · "}
                      <span class="font-mono">{host()}</span>
                    </>
                  )}
                </Show>
              </>
            }
            actions={
              <>
                <Button
                  onClick={() =>
                    setDialog({ kind: "rename-conn", env: props.env, conn: props.conn })
                  }
                >
                  Rename
                </Button>
                <Button
                  class="text-danger!"
                  onClick={() =>
                    setDialog({ kind: "remove-conn", env: props.env, conn: props.conn })
                  }
                >
                  Remove
                </Button>
              </>
            }
          />
          <Panel aria-label="Connection">
            <Field
              label="Status"
              step={0}
              action={
                <Button
                  size="sm"
                  disabled={status() === "pending"}
                  onClick={() => void runTest(props.env, props.conn)}
                >
                  {status() === "pending" ? "Testing…" : "Test"}
                </Button>
              }
            >
              <div class="flex flex-col gap-1" aria-live="polite">
                {/* Keyed, so each result arrives instead of just appearing. */}
                <Show when={status()} keyed>
                  {(current) => (
                    <Status status={current} class={enter(0)}>
                      {statusLabel[current]}
                    </Status>
                  )}
                </Show>
                <Show
                  when={(() => {
                    const s = f().connection.status;
                    return status() === "error" && s.state === "failed" ? s.error : false;
                  })()}
                >
                  {(error) => (
                    <p class={cn("text-sm text-fg-muted", enter(1))}>
                      <span class="font-mono text-danger">{error().code}</span> {error().message}
                    </p>
                  )}
                </Show>
              </div>
            </Field>
            <Field label="Databases" step={1}>
              <Show
                when={userDatabases(f().connection.knownDatabases).length > 0}
                fallback={<span class="text-fg-subtle">None yet. A passing test lists them.</span>}
              >
                <ul class="flex flex-col gap-0.5 font-mono text-[0.8rem] text-fg">
                  <For each={userDatabases(f().connection.knownDatabases)}>
                    {(db, i) => <li class={cn("truncate", enter(i()))}>{db}</li>}
                  </For>
                </ul>
              </Show>
            </Field>
            <Field
              label="Credential"
              step={2}
              action={
                <Button
                  size="sm"
                  onClick={() => setDialog({ kind: "replace", env: props.env, conn: props.conn })}
                >
                  Replace credential
                </Button>
              }
            />
          </Panel>
        </Page>
      )}
    </Show>
  );
}
