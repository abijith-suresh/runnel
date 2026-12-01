import { For, Show } from "solid-js";
import { ago, type Connection, type Environment, setState, state, testing, toast } from "../data";
import { setDialog } from "../dialogs";
import { href } from "../router";
import { Button, Icon } from "../ui";

export function Overview() {
  return (
    <div class="page">
      <header class="page-head">
        <div>
          <h1>Connections</h1>
          <p class="lede">
            Everything agents can reach. They see it all with one <code>runnel ls</code>, by name
            only.
          </p>
        </div>
        <div class="page-actions">
          <Button kind="ghost" icon="plus" onClick={() => setDialog({ kind: "new-env" })}>
            Environment
          </Button>
          <a class="btn btn-primary" href={href.add()}>
            <Icon name="plus" />
            <span>Add connection</span>
          </a>
        </div>
      </header>

      <Show when={state.envs.length > 0} fallback={<FirstRun />}>
        <div class="envs">
          <For each={state.envs}>{(env) => <EnvSection env={env} />}</For>
        </div>
      </Show>
    </div>
  );
}

function FirstRun() {
  return (
    <div class="first-run">
      <div class="channel-art" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <h2>Add your first connection</h2>
      <p>
        Paste a connection string once. Runnel keeps it in the OS keychain, and agents use the
        connection by name.
      </p>
      <a class="btn btn-primary" href={href.add()}>
        <Icon name="plus" />
        <span>Add connection</span>
      </a>
    </div>
  );
}

function EnvSection(props: { env: Environment }) {
  const setDefault = (id: string) => {
    const prev = props.env.defaultConnection;
    const envId = props.env.id;
    setState((s) => {
      const e = s.envs.find((x) => x.id === envId);
      if (e) e.defaultConnection = id;
    });
    const name = props.env.connections.find((c) => c.id === id)?.name;
    toast(`Agents can now leave -c off in ${props.env.name}; it means ${name}.`, {
      undo: () =>
        setState((s) => {
          const e = s.envs.find((x) => x.id === envId);
          if (e) e.defaultConnection = prev;
        }),
    });
  };
  return (
    <section class="env" aria-labelledby={`env-${props.env.id}`}>
      <header class="env-head">
        <h2 id={`env-${props.env.id}`} class="env-name">
          {props.env.name}
        </h2>
        <span class="env-count">
          {props.env.connections.length} connection{props.env.connections.length === 1 ? "" : "s"}
        </span>
        <div class="env-tools">
          <Show when={props.env.connections.length > 1}>
            <label class="inline-select">
              <span>Default</span>
              <select
                value={props.env.defaultConnection ?? ""}
                onChange={(e) => setDefault(e.currentTarget.value)}
              >
                <For each={props.env.connections}>
                  {(c) => <option value={c.id}>{c.name}</option>}
                </For>
              </select>
            </label>
          </Show>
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

      <ul class="channel">
        <For each={props.env.connections}>
          {(conn) => (
            <ConnRow
              env={props.env.name}
              conn={conn}
              isDefault={props.env.defaultConnection === conn.id}
            />
          )}
        </For>
        <li class="channel-add">
          <a href={href.add(props.env.name)}>
            <Icon name="plus" size={14} />
            Add a connection to {props.env.name}
          </a>
        </li>
      </ul>
    </section>
  );
}

function ConnRow(props: { env: string; conn: Connection; isDefault: boolean }) {
  const status = () => {
    if (testing[props.conn.id] !== undefined) return "testing";
    const t = props.conn.lastTest;
    if (!t) return "untested";
    return t.ok ? "ok" : "error";
  };
  const userDbs = () => props.conn.databases?.filter((d) => !d.system) ?? [];
  return (
    <li class={`conn conn-${status()}`}>
      <a class="conn-link" href={href.conn(props.env, props.conn.name)}>
        <span class="node" aria-hidden="true" />
        <span class="conn-id">
          <span class="conn-name">
            {props.conn.name}
            <Show when={props.isDefault}>
              <span class="tag" title="Agents can leave -c off">
                default
              </span>
            </Show>
          </span>
          <span class="conn-host">
            <span class="provider-dot" />
            MongoDB · {props.conn.host}
          </span>
        </span>
        <span class="conn-dbs">
          <Show
            when={userDbs().length > 0}
            fallback={<span class="muted small">No databases known yet</span>}
          >
            <For each={userDbs()}>
              {(db) => (
                <span
                  class={`db-chip ${props.conn.defaultDb === db.name ? "db-chip-default" : ""}`}
                  title={props.conn.defaultDb === db.name ? "Default database" : undefined}
                >
                  {db.name}
                </span>
              )}
            </For>
          </Show>
        </span>
        <span class="conn-status">
          <StatusLine conn={props.conn} status={status()} />
        </span>
        <Icon name="chevron" />
      </a>
    </li>
  );
}

export function StatusLine(props: { conn: Connection; status: string }) {
  return (
    <span class={`status status-${props.status}`}>
      <span class="status-dot" />
      <Show when={props.status === "testing"}>Testing…</Show>
      <Show when={props.status === "ok"}>Reachable · {ago(props.conn.lastTest?.at ?? 0)}</Show>
      <Show when={props.status === "error"}>{props.conn.lastTest?.error?.code}</Show>
      <Show when={props.status === "untested"}>Not tested</Show>
    </span>
  );
}
