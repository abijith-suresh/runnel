import { createMemo, For, Show } from "solid-js";
import { findConn, runTest, setState, state, testing, toast, updateConn } from "../data";
import { setDialog } from "../dialogs";
import { href } from "../router";
import { Button, Icon, TestState } from "../ui";

export function ConnectionView(props: { env: string; conn: string }) {
  const found = createMemo(() => findConn(props.env, props.conn));
  return (
    <Show
      when={found()}
      fallback={
        <div class="page page-narrow">
          <BackLink />
          <p class="muted">
            No connection{" "}
            <span class="mono">
              {props.env} / {props.conn}
            </span>
            .
          </p>
        </div>
      }
    >
      {(f) => <Detail envId={f().env.id} connId={f().conn.id} />}
    </Show>
  );
}

function BackLink() {
  return (
    <a class="back" href={href.overview()}>
      <Icon name="back" /> Connections
    </a>
  );
}

function Detail(props: { envId: string; connId: string }) {
  const env = createMemo(() => state.envs.find((e) => e.id === props.envId));
  const conn = createMemo(() => env()?.connections.find((c) => c.id === props.connId));
  const isTesting = () => Boolean(testing[props.connId]);
  const shared = () => (env()?.connections.length ?? 0) > 1;
  const isDefault = () => env()?.defaultConnection === props.connId;
  const ids = () => ({ envId: props.envId, connId: props.connId });

  const makeDefault = () => {
    setState((s) => {
      const e = s.envs.find((x) => x.id === props.envId);
      if (e) e.defaultConnection = props.connId;
    });
    toast(`Default for ${env()?.name}`);
  };

  const chooseDb = (db: string | null) => {
    const prev = conn()?.defaultDb ?? null;
    if (prev === db) return;
    const set = (v: string | null) =>
      updateConn(props.connId, (c) => {
        c.defaultDb = v;
      });
    set(db);
    toast(db ? `Default database: ${db}` : "No default database", () => set(prev));
  };

  return (
    <Show when={conn()}>
      {(c) => (
        <div class="page page-narrow">
          <BackLink />

          <header class="detail-head">
            <div class="detail-title">
              <p class="crumb">
                <span class="env-label">Environment</span> <span class="mono">{env()?.name}</span>
              </p>
              <h1 class="mono">
                {c().name}
                <Show when={shared() && isDefault()}>
                  <span class="tag">default</span>
                </Show>
              </h1>
              <p class="conn-host">MongoDB · {c().host}</p>
            </div>
            <div class="page-actions">
              <Show when={shared() && !isDefault()}>
                <Button kind="ghost" onClick={makeDefault}>
                  Make default
                </Button>
              </Show>
              <Button kind="ghost" onClick={() => setDialog({ kind: "rename-conn", ...ids() })}>
                Rename
              </Button>
              <Button kind="ghost" onClick={() => setDialog({ kind: "remove-conn", ...ids() })}>
                Remove
              </Button>
            </div>
          </header>

          <section class="panel row-panel" aria-label="Connection test">
            <div class="row-main">
              <TestState testing={isTesting()} ok={c().lastTest?.ok} />
              <Show when={!isTesting() && c().lastTest?.error}>
                {(err) => (
                  <p class="test-error">
                    <span class="mono">{err().code}</span> {err().message}
                  </p>
                )}
              </Show>
            </div>
            <Button disabled={isTesting()} onClick={() => runTest(props.connId)}>
              Test
            </Button>
          </section>

          <section class="panel" aria-labelledby="dbs-title">
            <h2 id="dbs-title" class="panel-title">
              Default database
            </h2>
            <div class="db-list" role="radiogroup" aria-labelledby="dbs-title">
              <For each={c().databases ?? (c().defaultDb ? [c().defaultDb as string] : [])}>
                {(db) => (
                  <label class={`db-row ${c().defaultDb === db ? "db-row-on" : ""}`}>
                    <input
                      type="radio"
                      name="default-db"
                      checked={c().defaultDb === db}
                      onChange={() => chooseDb(db)}
                    />
                    <span class="db-node" aria-hidden="true" />
                    <span class="mono">{db}</span>
                  </label>
                )}
              </For>
              <label class={`db-row ${c().defaultDb ? "" : "db-row-on"}`}>
                <input
                  type="radio"
                  name="default-db"
                  checked={!c().defaultDb}
                  onChange={() => chooseDb(null)}
                />
                <span class="db-node" aria-hidden="true" />
                <span>No default</span>
              </label>
            </div>
          </section>

          <section class="panel row-panel" aria-labelledby="cred-title">
            <h2 id="cred-title" class="panel-title">
              Credential
            </h2>
            <Button onClick={() => setDialog({ kind: "replace", ...ids() })}>
              Replace credential
            </Button>
          </section>
        </div>
      )}
    </Show>
  );
}
