import {
  Badge,
  Button,
  EmptyState,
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
import { createSignal, For, Show } from "solid-js";
import { type ActivityEntry, data, refreshActivity } from "../api";
import { enter, settle, when } from "../model";

const target = (entry: ActivityEntry) =>
  [entry.targets.env, entry.targets.connection].filter(Boolean).join(" / ");
// Entries come back as new objects on every load; keyed, rows already shown stay put.
const identity = (entry: ActivityEntry) =>
  `${entry.timestamp}\u0000${entry.operation}\u0000${target(entry)}`;

function Loading() {
  return (
    <Panel aria-label="Recent operations" aria-busy="true">
      <span class="sr-only" role="status">
        Loading activity
      </span>
      <div aria-hidden="true">
        <div class="h-8 border-b border-line" />
        <For each={[0.5, 0.35, 0.45, 0.3, 0.4]}>
          {(width) => (
            <div class="flex h-row items-center gap-6 border-b border-line px-4 last:border-b-0">
              <span class="rn-skeleton hidden h-3 w-24 sm:block" />
              <span class="rn-skeleton h-3" style={{ width: `${width * 100}%` }} />
            </div>
          )}
        </For>
      </div>
    </Panel>
  );
}

export function Activity() {
  // A return visit shows what it has at once and refreshes underneath.
  const [ready, setReady] = createSignal(data.activity !== null);
  const [failed, setFailed] = createSignal(false);
  const load = () => {
    const started = performance.now();
    setFailed(false);
    void refreshActivity()
      .catch(() => setFailed(data.activity === null))
      .then(() => settle(started))
      .then(() => setReady(true));
  };
  load();
  const entries = () => data.activity ?? [];
  return (
    <Page>
      <PageHeader title="Activity" />
      <Show when={ready()} fallback={<Loading />}>
        <Show
          when={!failed()}
          fallback={
            <EmptyState
              icon="alert"
              title="Activity did not load"
              description="The server did not answer. Your history is still on disk."
              action={
                <Button
                  onClick={() => {
                    setReady(false);
                    load();
                  }}
                >
                  Try again
                </Button>
              }
            />
          }
        >
          <Show
            when={entries().length > 0}
            fallback={
              <EmptyState
                icon="activity"
                title="No operations yet"
                description="Queries, scripts and exports that agents run through Runnel show up here."
              />
            }
          >
            <Panel aria-label="Recent operations">
              <Table>
                <THead>
                  <TR>
                    <TH class="hidden w-36 sm:table-cell">Time</TH>
                    <TH>Operation</TH>
                    <TH class="hidden md:table-cell">Target</TH>
                    <TH>Result</TH>
                  </TR>
                </THead>
                <TBody>
                  <For each={entries()} keyed={identity}>
                    {(item, i) => {
                      const entry = item();
                      const failed = entry.outcome.status === "error";
                      return (
                        <TR class={enter(i())}>
                          <TD class="hidden whitespace-nowrap text-fg-muted sm:table-cell">
                            {when(entry.timestamp)}
                          </TD>
                          <TD class="max-md:w-full max-md:max-w-0">
                            <span
                              class={`block truncate font-mono text-[0.8rem] ${failed ? "text-danger" : "text-fg"}`}
                            >
                              {entry.operation}
                            </span>
                            <div class="truncate text-xs text-fg-subtle md:hidden">
                              <span class="sm:hidden">{when(entry.timestamp)}</span>
                              <Show when={target(entry)}>
                                <span class="sm:hidden"> · </span>
                                <span class="font-mono">{target(entry)}</span>
                              </Show>
                            </div>
                          </TD>
                          <TD class="hidden font-mono text-[0.8rem] text-fg-muted md:table-cell">
                            {target(entry)}
                          </TD>
                          <TD class="whitespace-nowrap">
                            <Show
                              when={entry.outcome.status === "error" && entry.outcome}
                              fallback="OK"
                            >
                              {(outcome) => (
                                <Badge tone="danger" mono>
                                  {outcome().code}
                                </Badge>
                              )}
                            </Show>
                          </TD>
                        </TR>
                      );
                    }}
                  </For>
                </TBody>
              </Table>
            </Panel>
          </Show>
        </Show>
      </Show>
    </Page>
  );
}
