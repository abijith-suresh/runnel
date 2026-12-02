import {
  ButtonLink,
  DropdownMenu,
  EmptyState,
  Icon,
  Page,
  PageHeader,
  Panel,
  Status,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "@runnel/ui";
import { For, Show } from "solid-js";
import { type Connection, data, type Environment } from "../api";
import { setDialog } from "../dialogs";
import { connectionStatus, providerLabel, runTest, statusLabel } from "../model";
import { href } from "../router";

function AddButton() {
  return (
    <ButtonLink variant="primary" href={href.add()}>
      <Icon name="plus" size={14} />
      Add connection
    </ButtonLink>
  );
}

export function Overview() {
  const environments = () => data.config?.environments ?? [];
  return (
    <Page>
      <PageHeader title="Connections" actions={<AddButton />} />
      <Show
        when={environments().length > 0}
        fallback={<EmptyState icon="database" title="No connections" action={<AddButton />} />}
      >
        <Panel aria-label="Connections by environment">
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH class="hidden md:table-cell">Provider · host</TH>
                <TH class="w-24 md:w-32">Status</TH>
                <TH class="w-12">
                  <span class="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <For each={environments()} keyed={(env) => env.name}>
              {(env) => <EnvGroup env={env()} />}
            </For>
          </Table>
        </Panel>
      </Show>
    </Page>
  );
}

function EnvGroup(props: { env: Environment }) {
  return (
    <TBody>
      <TR class="border-t bg-bg">
        {/* Two columns wide; the hidden host column makes it span name and status on phones. */}
        <th colspan={2} scope="rowgroup" class="h-9 pr-3 pl-4 text-left font-normal">
          <span class="inline-flex min-w-0 items-baseline gap-2">
            <span class="text-xs font-medium tracking-wide text-fg-subtle uppercase">
              Environment
            </span>
            <span class="truncate font-mono text-[0.8rem] font-medium text-fg">
              {props.env.name}
            </span>
          </span>
        </th>
        <td class="hidden md:table-cell" />
        <TD class="h-9 text-right">
          <DropdownMenu
            aria-label={`Actions for environment ${props.env.name}`}
            trigger={<Icon name="more" />}
            items={[
              {
                label: "Rename environment",
                onSelect: () => setDialog({ kind: "rename-env", env: props.env.name }),
              },
              {
                label: "Remove environment",
                danger: true,
                separated: true,
                onSelect: () => setDialog({ kind: "remove-env", env: props.env.name }),
              },
            ]}
          />
        </TD>
      </TR>
      <Show
        when={props.env.connections.length > 0}
        fallback={
          <TR>
            <TD colspan={4} class="text-fg-subtle">
              No connections
            </TD>
          </TR>
        }
      >
        <For each={props.env.connections} keyed={(conn) => conn.name}>
          {(conn) => <ConnectionRow env={props.env.name} conn={conn()} />}
        </For>
      </Show>
    </TBody>
  );
}

function Host(props: { conn: Connection }) {
  return (
    <>
      {providerLabel(props.conn.provider)}
      <Show when={props.conn.host}>
        {(host) => (
          <>
            {" · "}
            <span class="font-mono text-[0.8rem]">{host()}</span>
          </>
        )}
      </Show>
    </>
  );
}

function ConnectionRow(props: { env: string; conn: Connection }) {
  const status = () => connectionStatus(props.env, props.conn);
  return (
    <TR interactive class="relative">
      <TD class="max-md:w-full max-md:max-w-0">
        <a
          href={href.conn(props.env, props.conn.name)}
          class="block truncate font-mono text-[0.8rem] text-fg outline-none after:absolute after:inset-0 after:rounded-sm after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
        >
          {props.conn.name}
        </a>
        <div class="truncate text-sm text-fg-muted md:hidden">
          <Host conn={props.conn} />
        </div>
      </TD>
      <TD class="hidden text-fg-muted md:table-cell">
        <Host conn={props.conn} />
      </TD>
      <TD>
        <Status status={status()}>{statusLabel[status()]}</Status>
      </TD>
      <TD class="relative z-10 text-right">
        <DropdownMenu
          aria-label={`Actions for ${props.conn.name}`}
          trigger={<Icon name="more" />}
          items={[
            {
              label: "Test",
              disabled: status() === "pending",
              onSelect: () => void runTest(props.env, props.conn.name),
            },
            {
              label: "Rename",
              onSelect: () =>
                setDialog({ kind: "rename-conn", env: props.env, conn: props.conn.name }),
            },
            {
              label: "Remove",
              danger: true,
              separated: true,
              onSelect: () =>
                setDialog({ kind: "remove-conn", env: props.env, conn: props.conn.name }),
            },
          ]}
        />
      </TD>
    </TR>
  );
}
