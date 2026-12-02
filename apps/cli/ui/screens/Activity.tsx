import {
  Badge,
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
import { For, Show } from "solid-js";
import { type ActivityEntry, data, refreshActivity } from "../api";
import { when } from "../model";

const target = (entry: ActivityEntry) =>
  [entry.targets.env, entry.targets.connection].filter(Boolean).join(" / ");

export function Activity() {
  void refreshActivity().catch(() => undefined);
  const entries = () => data.activity ?? [];
  return (
    <Page>
      <PageHeader title="Activity" />
      <Show when={data.activity !== null}>
        <Show when={entries().length > 0} fallback={<EmptyState title="No operations yet" />}>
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
                  {(entry) => {
                    const failed = entry.outcome.status === "error";
                    return (
                      <TR>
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
    </Page>
  );
}
