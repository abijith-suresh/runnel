import { For, Show } from "solid-js";
import { state, when } from "../data";

const isError = (r: string) => r !== "ok" && r !== "truncated";

export function Activity() {
  return (
    <div class="page">
      <header class="page-head">
        <h1>Activity</h1>
      </header>
      <div class="panel ops" role="table" aria-label="Recent operations">
        <div class="ops-row ops-headrow" role="row">
          <span role="columnheader">Time</span>
          <span role="columnheader">Operation</span>
          <span role="columnheader">Target</span>
          <span role="columnheader">Result</span>
        </div>
        <For each={state.ops}>
          {(o) => (
            <div class={`ops-row ${isError(o.result) ? "ops-err" : ""}`} role="row">
              <span role="cell" class="ops-time">
                {when(o.at)}
              </span>
              <span role="cell" class="ops-op mono">
                <span class="op-verb">{o.op}</span> {o.target}
              </span>
              <span role="cell" class="ops-where mono">
                {o.env ? `${o.env} / ${o.conn}${o.db ? ` / ${o.db}` : ""}` : ""}
              </span>
              <span role="cell" class="ops-result">
                <Show when={isError(o.result)} fallback={o.detail || "OK"}>
                  <span class="mono err-code">{o.result}</span>
                </Show>
                <Show when={o.result === "truncated"}>
                  <span class="tag tag-quiet">truncated</span>
                </Show>
              </span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
