import { For, Show } from "solid-js";
import { state, when } from "../data";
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
} from "../kit";

const isError = (r: string) => r !== "ok" && r !== "truncated";

export function Activity() {
  return (
    <Page>
      <PageHeader title="Activity" />
      <Show when={state.ops.length > 0} fallback={<EmptyState title="No operations yet" />}>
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
              <For each={state.ops}>
                {(o) => (
                  <TR>
                    <TD class="hidden whitespace-nowrap text-fg-muted sm:table-cell">
                      {when(o.at)}
                    </TD>
                    <TD class="max-md:w-full max-md:max-w-0">
                      <span class="block truncate font-mono text-[0.8rem]">
                        <span class={isError(o.result) ? "text-danger" : "text-fg"}>{o.op}</span>{" "}
                        <span class="text-fg-muted">{o.target}</span>
                      </span>
                      <div class="truncate text-xs text-fg-subtle md:hidden">
                        <span class="sm:hidden">{when(o.at)}</span>
                        <Show when={o.env}>
                          <span class="sm:hidden"> · </span>
                          <span class="font-mono">
                            {o.env} / {o.conn}
                            {o.db ? ` / ${o.db}` : ""}
                          </span>
                        </Show>
                      </div>
                    </TD>
                    <TD class="hidden font-mono text-[0.8rem] text-fg-muted md:table-cell">
                      {o.env ? `${o.env} / ${o.conn}${o.db ? ` / ${o.db}` : ""}` : ""}
                    </TD>
                    <TD class="whitespace-nowrap">
                      <span class="inline-flex items-center gap-2">
                        <Show when={isError(o.result)} fallback={o.detail || "OK"}>
                          <Badge tone="danger" mono>
                            {o.result}
                          </Badge>
                        </Show>
                        <Show when={o.result === "truncated"}>
                          <Badge tone="warning">truncated</Badge>
                        </Show>
                      </span>
                    </TD>
                  </TR>
                )}
              </For>
            </TBody>
          </Table>
        </Panel>
      </Show>
    </Page>
  );
}
