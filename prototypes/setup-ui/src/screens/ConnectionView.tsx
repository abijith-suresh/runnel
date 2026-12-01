import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { connStatus, findConn, runTest, state, statusLabel } from "../data";
import { setDialog } from "../dialogs";
import { Button, Icon, Page, PageHeader, Panel, PanelRow, Status } from "../kit";
import { href } from "../router";

function Crumbs(props: { env: string }) {
  return (
    <nav aria-label="Breadcrumb" class="flex items-center gap-1.5">
      <a href={href.overview()} class="inline-flex items-center gap-1 hover:text-fg">
        <Icon name="arrow-left" size={14} />
        Connections
      </a>
      <span aria-hidden="true">/</span>
      <span class="font-mono">{props.env}</span>
    </nav>
  );
}

export function ConnectionView(props: { env: string; conn: string }) {
  const found = createMemo(() => findConn(props.env, props.conn));
  return (
    <Show
      when={found()}
      fallback={
        <Page>
          <PageHeader eyebrow={<Crumbs env={props.env} />} title={props.conn} mono />
          <p class="text-fg-muted">No such connection.</p>
        </Page>
      }
    >
      {(f) => <Detail envId={f().env.id} connId={f().conn.id} />}
    </Show>
  );
}

function Field(props: { label: string; children?: JSX.Element; action?: JSX.Element }) {
  return (
    <PanelRow class="flex-nowrap items-start">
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

function Detail(props: { envId: string; connId: string }) {
  const env = createMemo(() => state.envs.find((e) => e.id === props.envId));
  const conn = createMemo(() => env()?.connections.find((c) => c.id === props.connId));
  const ids = () => ({ envId: props.envId, connId: props.connId });
  return (
    <Show when={conn()}>
      {(c) => (
        <Page>
          <PageHeader
            eyebrow={<Crumbs env={env()?.name ?? ""} />}
            title={c().name}
            mono
            meta={
              <>
                MongoDB · <span class="font-mono">{c().host}</span>
              </>
            }
            actions={
              <>
                <Button onClick={() => setDialog({ kind: "rename-conn", ...ids() })}>Rename</Button>
                <Button
                  class="text-danger!"
                  onClick={() => setDialog({ kind: "remove-conn", ...ids() })}
                >
                  Remove
                </Button>
              </>
            }
          />

          <Panel aria-label="Connection">
            <Field
              label="Status"
              action={
                <Button
                  size="sm"
                  disabled={connStatus(c()) === "pending"}
                  onClick={() => runTest(props.connId)}
                >
                  Test
                </Button>
              }
            >
              <div class="flex flex-col gap-1" aria-live="polite">
                <Status status={connStatus(c())}>{statusLabel[connStatus(c())]}</Status>
                <Show when={connStatus(c()) === "error" && c().lastTest?.error}>
                  {(err) => (
                    <p class="text-sm text-fg-muted">
                      <span class="font-mono text-danger">{err().code}</span> {err().message}
                    </p>
                  )}
                </Show>
              </div>
            </Field>
            <Field label="Databases">
              <Show
                when={(c().databases?.length ?? 0) > 0}
                fallback={<span class="text-fg-subtle">None known</span>}
              >
                <ul class="flex flex-col gap-0.5 font-mono text-[0.8rem] text-fg">
                  <For each={c().databases ?? []}>{(db) => <li>{db}</li>}</For>
                </ul>
              </Show>
            </Field>
            <Field
              label="Credential"
              action={
                <Button size="sm" onClick={() => setDialog({ kind: "replace", ...ids() })}>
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
