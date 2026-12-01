import { For, Show } from "solid-js";
import { type Connection, type Environment, state, testing } from "../data";
import { setDialog } from "../dialogs";
import { href } from "../router";
import { Button, Icon, TestState } from "../ui";

export function Overview() {
  return (
    <div class="page">
      <header class="page-head">
        <h1>Connections</h1>
        <a class="btn btn-primary" href={href.add()}>
          <Icon name="plus" />
          <span>Add connection</span>
        </a>
      </header>

      <Show when={state.envs.length > 0} fallback={<p class="muted">No connections yet.</p>}>
        <div class="envs">
          <For each={state.envs}>{(env) => <EnvSection env={env} />}</For>
        </div>
      </Show>
    </div>
  );
}

function EnvSection(props: { env: Environment }) {
  return (
    <section class="env" aria-labelledby={`env-${props.env.id}`}>
      <header class="env-head">
        <div class="env-title">
          <span class="env-label">Environment</span>
          <h2 id={`env-${props.env.id}`} class="env-name">
            {props.env.name}
          </h2>
        </div>
        <div class="env-tools">
          <Button
            small
            kind="ghost"
            onClick={() => setDialog({ kind: "rename-env", envId: props.env.id })}
          >
            Rename
          </Button>
          <Button
            small
            kind="ghost"
            onClick={() => setDialog({ kind: "remove-env", envId: props.env.id })}
          >
            Remove
          </Button>
        </div>
      </header>

      <Show
        when={props.env.connections.length > 0}
        fallback={<p class="muted env-empty">No connections</p>}
      >
        <ul class="channel">
          <For each={props.env.connections}>
            {(conn) => (
              <ConnRow
                env={props.env.name}
                conn={conn}
                isDefault={
                  props.env.connections.length > 1 && props.env.defaultConnection === conn.id
                }
              />
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}

function ConnRow(props: { env: string; conn: Connection; isDefault: boolean }) {
  const isTesting = () => Boolean(testing[props.conn.id]);
  const state = () =>
    isTesting()
      ? "testing"
      : !props.conn.lastTest
        ? "untested"
        : props.conn.lastTest.ok
          ? "ok"
          : "error";
  return (
    <li class={`conn conn-${state()}`}>
      <a class="conn-link" href={href.conn(props.env, props.conn.name)}>
        <span class="node" aria-hidden="true" />
        <span class="conn-id">
          <span class="conn-name">
            {props.conn.name}
            <Show when={props.isDefault}>
              <span class="tag">default</span>
            </Show>
          </span>
          <span class="conn-host">MongoDB · {props.conn.host}</span>
        </span>
        <TestState testing={isTesting()} ok={props.conn.lastTest?.ok} />
        <Icon name="chevron" />
      </a>
    </li>
  );
}
