import {
  Button,
  DropdownMenu,
  EmptyState,
  Icon,
  InlineError,
  Page,
  PageHeader,
  Panel,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from "@runnel/ui";
import { createEffect, createMemo, For, Show } from "solid-js";
import { type Connection, type Environment, environments } from "../api";
import { setDialog } from "../dialogs";
import { check, checkFailure, step, userDatabases } from "../model";
import { Names } from "../names";
import { href } from "../router";

export function AddButton() {
  return (
    <Button variant="primary" onClick={() => setDialog({ kind: "add" })}>
      <Icon name="plus" size={14} />
      Add connection
    </Button>
  );
}

export function Connections() {
  // On opening the page, and for connections that appear while it is open.
  let which: "stale" | "new" = "stale";
  createEffect(environments, (all) => {
    for (const env of all)
      for (const connection of env.connections) void check(env.name, connection, which);
    which = "new";
  });
  // Rows stagger in top to bottom across environments: each header, then its connections.
  const order = createMemo(() => {
    let next = 0;
    return new Map(
      environments().map((env) => {
        const first = next;
        next += 1 + env.connections.length;
        return [env.name, first];
      })
    );
  });
  return (
    <Page>
      <Show
        when={environments().length > 0}
        fallback={
          <>
            <PageHeader title="Connections" />
            <EmptyState
              icon="database"
              title="No connections"
              description="Add a connection string once. Agents then use it by name and never see it."
              action={<AddButton />}
            />
          </>
        }
      >
        <PageHeader title="Connections" actions={<AddButton />} />
        <Panel class="@container" aria-label="Connections by environment">
          <Table class="table-fixed">
            <THead>
              <TR>
                <TH class="@4xl:w-9/25">Name</TH>
                <TH class="hidden @4xl:table-cell @4xl:w-1/4">Host</TH>
                <TH class="hidden @4xl:table-cell">Databases</TH>
                <TH class="w-14">
                  <span class="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <For each={environments()} keyed={(env) => env.name}>
              {(env) => <EnvGroup env={env()} first={order().get(env().name) ?? 0} />}
            </For>
          </Table>
        </Panel>
      </Show>
    </Page>
  );
}

/*
 * A panel too narrow for three columns stacks them in the first one.
 *
 * Rows enter cell by cell: a transform on the <tr> would clash with its hover transition, so
 * the row only carries the stagger step and each cell plays rn-enter.
 */
function EnvGroup(props: { env: Environment; first: number }) {
  return (
    <TBody>
      <TR class={`border-t bg-bg ${step(props.first)}`}>
        {/* A long name runs on into the empty cells beside it. */}
        <th
          scope="rowgroup"
          class="h-9 pr-3 pl-4 text-left font-mono text-mono font-medium whitespace-nowrap text-fg @max-4xl:truncate rn-enter"
        >
          {props.env.name}
        </th>
        <td class="hidden @4xl:table-cell" />
        <td class="hidden @4xl:table-cell" />
        <TD class="h-9 text-right rn-enter">
          <DropdownMenu
            aria-label={`Actions for environment ${props.env.name}`}
            trigger={<Icon name="more" />}
            items={[
              {
                label: "Add connection",
                onSelect: () => setDialog({ kind: "add", env: props.env.name }),
              },
              {
                label: "Rename",
                onSelect: () => setDialog({ kind: "rename", env: props.env.name }),
              },
              {
                label: "Remove",
                danger: true,
                separated: true,
                onSelect: () => setDialog({ kind: "remove", env: props.env.name }),
              },
            ]}
          />
        </TD>
      </TR>
      <For
        each={props.env.connections}
        keyed={(conn) => conn.name}
        fallback={
          <TR>
            <TD class="text-fg-subtle first:pl-8 rn-enter">No connections</TD>
            <td class="hidden @4xl:table-cell" />
            <td class="hidden @4xl:table-cell" />
            <td />
          </TR>
        }
      >
        {(conn, i) => (
          <ConnectionRow env={props.env.name} conn={conn()} step={props.first + 1 + i()} />
        )}
      </For>
    </TBody>
  );
}

const hosts = (connection: Connection) => connection.host?.split(",") ?? [];

function Databases(props: { env: string; conn: Connection }) {
  const names = createMemo(() => userDatabases(props.conn));
  return (
    <Show
      when={checkFailure(props.env, props.conn)}
      fallback={
        <Show
          when={props.conn.databases}
          fallback={<span class="text-fg-subtle rn-late">Checking…</span>}
        >
          <Show when={names().length > 0} fallback={<span class="text-fg-subtle">None yet</span>}>
            <Names names={names()} />
          </Show>
        </Show>
      }
    >
      {(failure) => <InlineError>{failure().message}</InlineError>}
    </Show>
  );
}

function ConnectionRow(props: { env: string; conn: Connection; step: number }) {
  return (
    <TR interactive class={`relative ${step(props.step)}`}>
      <TD class="first:pl-8 @max-4xl:py-2 rn-enter">
        <a
          href={href.browse({ env: props.env, conn: props.conn.name })}
          class="block font-mono text-mono text-fg outline-none wrap-anywhere @4xl:truncate after:absolute after:inset-0 after:rounded-sm after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
          title={props.conn.name}
        >
          {props.conn.name}
        </a>
        <div class="flex flex-col text-fg-muted @4xl:hidden">
          <Names names={hosts(props.conn)} />
          <Databases env={props.env} conn={props.conn} />
        </div>
      </TD>
      <TD class="hidden text-fg-muted @4xl:table-cell rn-enter">
        <Names names={hosts(props.conn)} />
      </TD>
      <TD class="hidden py-1.5 text-fg-muted @4xl:table-cell rn-enter">
        <Databases env={props.env} conn={props.conn} />
      </TD>
      <TD class="relative z-10 text-right rn-enter">
        <DropdownMenu
          aria-label={`Actions for ${props.conn.name}`}
          trigger={<Icon name="more" />}
          items={[
            {
              label: "Rename",
              onSelect: () => setDialog({ kind: "rename", env: props.env, conn: props.conn.name }),
            },
            {
              label: "Replace connection string",
              onSelect: () => setDialog({ kind: "replace", env: props.env, conn: props.conn.name }),
            },
            {
              label: "Remove",
              danger: true,
              separated: true,
              onSelect: () => setDialog({ kind: "remove", env: props.env, conn: props.conn.name }),
            },
          ]}
        />
      </TD>
    </TR>
  );
}
