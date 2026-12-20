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
import { createSignal, For, onCleanup, Show } from "solid-js";
import type { HistoryEntry } from "../../src/protocol.ts";
import { call } from "../api";
import { enter, settle, when } from "../model";

const target = (entry: HistoryEntry) => [entry.env, entry.connection].filter(Boolean).join(" / ");
const [entries, setEntries] = createSignal<readonly HistoryEntry[]>();
export const clearActivity = () => setEntries(undefined);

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
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const [failed, setFailed] = createSignal<string>();
  const load = async () => {
    const started = performance.now();
    setFailed(undefined);
    const reply = await call("history", {}, controller.signal);
    if (!entries()) await settle(started);
    if (controller.signal.aborted) return;
    if (reply.ok) setEntries(reply.data.entries);
    else {
      clearActivity();
      setFailed(reply.error.message);
    }
  };
  void load();
  return (
    <Page>
      <PageHeader title="Activity" />
      <Show when={entries() || failed()} fallback={<Loading />}>
        <Show
          when={!failed()}
          fallback={
            <EmptyState
              icon="alert"
              title="Activity did not load"
              description={failed()}
              action={<Button onClick={() => void load()}>Try again</Button>}
            />
          }
        >
          <Show
            when={entries()?.length}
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
                  <For each={entries()}>
                    {(entry, i) => (
                      <TR class={enter(i())}>
                        <TD class="hidden whitespace-nowrap text-fg-muted sm:table-cell">
                          {when(entry.timestamp)}
                        </TD>
                        <TD class="max-md:w-full max-md:max-w-0">
                          <span
                            class={`block truncate font-mono text-[0.8rem] ${entry.error ? "text-danger" : "text-fg"}`}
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
                          <Show when={entry.error} fallback="OK">
                            {(code) => (
                              <Badge tone="danger" mono>
                                {code()}
                              </Badge>
                            )}
                          </Show>
                        </TD>
                      </TR>
                    )}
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
