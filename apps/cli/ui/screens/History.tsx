import {
  EmptyState,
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
import { createEffect, For, Show } from "solid-js";
import { ERRORS, type HistoryEntry } from "../../src/protocol.ts";
import { call, overview } from "../api";
import { createRead, duration, enter, when } from "../model";

const connection = (entry: HistoryEntry) =>
  [entry.env, entry.connection].filter(Boolean).join(" / ");

function Loading() {
  return (
    <Panel aria-label="History" aria-busy="true">
      <span class="sr-only" role="status">
        Loading history
      </span>
      <div aria-hidden="true">
        <div class="h-8 border-b border-line" />
        <For each={["w-1/2", "w-1/3", "w-2/5"]}>
          {(width) => (
            <div class="flex h-row items-center gap-6 border-b border-line px-4 last:border-b-0">
              <span class="hidden h-3 w-24 sm:block rn-skeleton" />
              <span class={`h-3 rn-skeleton ${width}`} />
            </div>
          )}
        </For>
      </div>
    </Panel>
  );
}

export function History() {
  const history = createRead<readonly HistoryEntry[]>();
  // The overview is re-read every few seconds while the page is visible. This follows it.
  createEffect(overview, () => {
    void history.read(async (signal) => {
      const reply = await call("history", {}, signal);
      return reply.ok ? { ok: true, data: reply.data.entries } : reply;
    });
  });
  return (
    <Page>
      <PageHeader title="History" />
      <Show
        when={history.data()}
        fallback={
          <Show when={history.error()} fallback={<Loading />}>
            {(failure) => <InlineError>{failure().message}</InlineError>}
          </Show>
        }
      >
        {(entries) => (
          <Show
            when={entries().length > 0}
            fallback={
              <EmptyState
                icon="history"
                title={overview()?.settings.historyEnabled ? "No history yet" : "History is off"}
                description={
                  overview()?.settings.historyEnabled
                    ? "Commands that agents and people run in a terminal show up here."
                    : "Turn on Keep history in Settings to see commands here."
                }
              />
            }
          >
            <Panel aria-label="History">
              <Table>
                <THead>
                  <TR>
                    <TH class="hidden w-36 sm:table-cell">Time</TH>
                    <TH class="max-sm:pl-4">Command</TH>
                    <TH class="hidden md:table-cell">Connection</TH>
                    <TH class="w-24 text-right">Duration</TH>
                  </TR>
                </THead>
                <TBody>
                  {/* Keyed by content, so rows already on screen stay as they are. */}
                  <For each={entries()} keyed={(entry) => JSON.stringify(entry)}>
                    {(entry, i) => (
                      <TR class={enter(i())}>
                        <TD class="hidden whitespace-nowrap text-fg-muted sm:table-cell">
                          {when(entry().timestamp)}
                        </TD>
                        <TD class="max-md:py-2 max-sm:pl-4">
                          <div class="flex flex-col gap-x-3 md:flex-row md:items-center">
                            <span class="font-mono text-mono md:w-20">{entry().operation}</span>
                            <span class="text-sm wrap-anywhere text-fg-subtle md:hidden">
                              <span class="sm:hidden">
                                {when(entry().timestamp)}
                                {connection(entry()) && " · "}
                              </span>
                              <span class="font-mono">{connection(entry())}</span>
                            </span>
                            <Show when={entry().error}>
                              {(code) => <InlineError>{ERRORS[code()]}</InlineError>}
                            </Show>
                          </div>
                        </TD>
                        <TD class="hidden font-mono text-mono text-fg-muted md:table-cell">
                          {connection(entry())}
                        </TD>
                        <TD class="text-right whitespace-nowrap text-fg-muted">
                          {duration(entry().durationMs)}
                        </TD>
                      </TR>
                    )}
                  </For>
                </TBody>
              </Table>
            </Panel>
          </Show>
        )}
      </Show>
    </Page>
  );
}
