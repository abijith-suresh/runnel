import { createMemo, createSignal, For, Show } from "solid-js";
import {
  ago,
  dateLabel,
  findConn,
  runTest,
  setState,
  state,
  TEST_STEPS,
  testing,
  toast,
} from "../data";
import { setDialog } from "../dialogs";
import { href } from "../router";
import { Button, Icon } from "../ui";

export function ConnectionView(props: { env: string; conn: string }) {
  const found = createMemo(() => findConn(props.env, props.conn));
  return (
    <Show
      when={found()}
      fallback={
        <div class="page">
          <a class="back" href={href.overview()}>
            <Icon name="back" /> Connections
          </a>
          <p class="muted">
            There's no connection called <code>{props.conn}</code> in <code>{props.env}</code>.
          </p>
        </div>
      }
    >
      {(f) => <Detail envId={f().env.id} connId={f().conn.id} />}
    </Show>
  );
}

function Detail(props: { envId: string; connId: string }) {
  const env = createMemo(() => stateEnv(props.envId));
  const conn = createMemo(() => env()?.connections.find((c) => c.id === props.connId));
  const step = () => testing[props.connId];
  const isTesting = () => step() !== undefined;
  const isEnvDefault = () => env()?.defaultConnection === props.connId;

  return (
    <Show when={conn()}>
      {(c) => (
        <div class="page">
          <a class="back" href={href.overview()}>
            <Icon name="back" /> Connections
          </a>

          <header class="detail-head">
            <div class="detail-title">
              <p class="crumb mono">{env()?.name} /</p>
              <h1 class="mono">{c().name}</h1>
              <p class="detail-meta">
                <span class="provider-dot" /> MongoDB
                <span class="sep">·</span>
                <span class="mono">{c().host}</span>
                <span class="sep">·</span>
                <Show
                  when={isEnvDefault()}
                  fallback={
                    <button
                      type="button"
                      class="linkish"
                      onClick={() => {
                        setState((s) => {
                          const e = s.envs.find((x) => x.id === props.envId);
                          if (e) e.defaultConnection = props.connId;
                        });
                        toast(`${c().name} is now the default in ${env()?.name}.`);
                      }}
                    >
                      Make default for {env()?.name}
                    </button>
                  }
                >
                  <span class="tag">default in {env()?.name}</span>
                </Show>
              </p>
            </div>
            <div class="page-actions">
              <Button
                kind="ghost"
                icon="edit"
                onClick={() =>
                  setDialog({ kind: "rename-conn", envId: props.envId, connId: props.connId })
                }
              >
                Rename
              </Button>
              <Button
                kind="ghost"
                icon="trash"
                onClick={() =>
                  setDialog({ kind: "remove-conn", envId: props.envId, connId: props.connId })
                }
              >
                Remove
              </Button>
            </div>
          </header>

          <section class="panel test-panel" aria-label="Connection test">
            <Show
              when={isTesting()}
              fallback={
                <div class="test-result">
                  <Show
                    when={c().lastTest}
                    fallback={
                      <div class="test-summary">
                        <span class="status status-untested">
                          <span class="status-dot" />
                          Not tested yet
                        </span>
                        <p class="muted">
                          Saving didn't need a live connection. Test it to check the credential and
                          find its databases.
                        </p>
                      </div>
                    }
                  >
                    {(t) => (
                      <Show
                        when={t().ok}
                        fallback={
                          <div class="test-summary">
                            <span class="status status-error">
                              <span class="status-dot" />
                              Test failed · {ago(t().at)}
                            </span>
                            <p class="test-error">
                              <code>{t().error?.code}</code> {t().error?.message}
                            </p>
                            <p class="muted">{t().error?.hint}</p>
                          </div>
                        }
                      >
                        <div class="test-summary">
                          <span class="status status-ok">
                            <span class="status-dot" />
                            Reachable
                          </span>
                          <p class="test-facts">
                            <span>{t().version}</span>
                            <span class="mono">{t().ms} ms</span>
                            <span>
                              {c().databases?.filter((d) => !d.system).length ?? 0} databases
                            </span>
                            <span class="muted">tested {ago(t().at)}</span>
                          </p>
                        </div>
                      </Show>
                    )}
                  </Show>
                  <div class="test-actions">
                    <Show when={c().lastTest && !c().lastTest?.ok}>
                      <Button
                        icon="key"
                        onClick={() =>
                          setDialog({ kind: "replace", envId: props.envId, connId: props.connId })
                        }
                      >
                        Replace credential
                      </Button>
                    </Show>
                    <Button kind="primary" icon="pulse" onClick={() => runTest(props.connId)}>
                      {c().lastTest ? "Test again" : "Test connection"}
                    </Button>
                  </div>
                </div>
              }
            >
              <ol class="steps" aria-live="polite">
                <For each={TEST_STEPS as unknown as string[]}>
                  {(s, i) => (
                    <li
                      class={
                        i() < (step() ?? 0)
                          ? "step-done"
                          : i() === step()
                            ? "step-run"
                            : "step-wait"
                      }
                    >
                      <span class="step-mark" />
                      {s}
                    </li>
                  )}
                </For>
              </ol>
            </Show>
          </section>

          <div class="detail-grid">
            <section class="panel" aria-labelledby="dbs-title">
              <header class="panel-head">
                <h2 id="dbs-title">Default database</h2>
                <p class="muted small">
                  Agents can leave <code>-d</code> off for this one.
                </p>
              </header>
              <DatabasePicker envId={props.envId} connId={props.connId} />
            </section>

            <div class="detail-side">
              <section class="panel" aria-labelledby="cred-title">
                <header class="panel-head">
                  <h2 id="cred-title">Credential</h2>
                </header>
                <div class="sealed">
                  <span class="sealed-icon">
                    <Icon name="lock" size={18} />
                  </span>
                  <div>
                    <p>
                      Saved in the OS keychain on {dateLabel(c().credentialSavedAt)}. It's never
                      shown here or to agents.
                    </p>
                    <p class="muted small">
                      Last used by an agent: {c().lastUsedAt ? ago(c().lastUsedAt ?? 0) : "never"}
                    </p>
                  </div>
                </div>
                <Button
                  icon="key"
                  onClick={() =>
                    setDialog({ kind: "replace", envId: props.envId, connId: props.connId })
                  }
                >
                  Replace credential
                </Button>
              </section>

              <section class="panel" aria-labelledby="agents-title">
                <header class="panel-head">
                  <h2 id="agents-title">How agents reach it</h2>
                </header>
                <AgentCommands
                  env={env()?.name ?? ""}
                  conn={c().name}
                  envDefault={isEnvDefault()}
                  defaultDb={c().defaultDb}
                  other={c().databases?.find((d) => !d.system && d.name !== c().defaultDb)?.name}
                />
              </section>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

const stateEnv = (id: string) => state.envs.find((e) => e.id === id);

function DatabasePicker(props: { envId: string; connId: string }) {
  const conn = () => stateEnv(props.envId)?.connections.find((c) => c.id === props.connId);
  const [showSystem, setShowSystem] = createSignal(false);
  const userDbs = () => conn()?.databases?.filter((d) => !d.system) ?? [];
  const systemDbs = () => conn()?.databases?.filter((d) => d.system) ?? [];
  const choose = (name: string | null) => {
    const prev = conn()?.defaultDb ?? null;
    if (prev === name) return;
    const set = (v: string | null) =>
      setState((s) => {
        const c = s.envs
          .find((x) => x.id === props.envId)
          ?.connections.find((x) => x.id === props.connId);
        if (c) c.defaultDb = v;
      });
    set(name);
    toast(name ? `Default database is now ${name}.` : "No default database. Agents must pass -d.", {
      undo: () => set(prev),
    });
  };
  return (
    <Show
      when={conn()?.databases}
      fallback={
        <div class="empty-dbs">
          <p>No databases known yet.</p>
          <p class="muted small">A successful test lists the databases this credential reaches.</p>
        </div>
      }
    >
      <div class="db-list" role="radiogroup" aria-label="Default database">
        <For each={userDbs()}>
          {(db) => (
            <label class={`db-row ${conn()?.defaultDb === db.name ? "db-row-on" : ""}`}>
              <input
                type="radio"
                name="default-db"
                checked={conn()?.defaultDb === db.name}
                onChange={() => choose(db.name)}
              />
              <span class="db-node" aria-hidden="true" />
              <span class="db-name mono">{db.name}</span>
              <span class="db-meta">
                {db.collections} collections · {db.size}
              </span>
              <Show when={conn()?.defaultDb === db.name}>
                <span class="tag">default</span>
              </Show>
            </label>
          )}
        </For>
        <Show when={showSystem()}>
          <For each={systemDbs()}>
            {(db) => (
              <label
                class={`db-row db-row-system ${conn()?.defaultDb === db.name ? "db-row-on" : ""}`}
              >
                <input
                  type="radio"
                  name="default-db"
                  checked={conn()?.defaultDb === db.name}
                  onChange={() => choose(db.name)}
                />
                <span class="db-node" aria-hidden="true" />
                <span class="db-name mono">{db.name}</span>
                <span class="db-meta">system</span>
              </label>
            )}
          </For>
        </Show>
        <label class={`db-row db-row-none ${conn()?.defaultDb ? "" : "db-row-on"}`}>
          <input
            type="radio"
            name="default-db"
            checked={!conn()?.defaultDb}
            onChange={() => choose(null)}
          />
          <span class="db-node" aria-hidden="true" />
          <span class="db-name">No default</span>
          <span class="db-meta">agents always pass -d</span>
        </label>
      </div>
      <div class="db-foot">
        <Show when={systemDbs().length > 0}>
          <button type="button" class="linkish small" onClick={() => setShowSystem((v) => !v)}>
            {showSystem() ? "Hide" : "Show"} {systemDbs().length} system databases
          </button>
        </Show>
        <span class="muted small">
          From the last test{conn()?.lastTest?.ok ? `, ${ago(conn()?.lastTest?.at ?? 0)}` : ""}
        </span>
      </div>
    </Show>
  );
}

function AgentCommands(props: {
  env: string;
  conn: string;
  envDefault: boolean;
  defaultDb: string | null;
  other?: string;
}) {
  const c = () => (props.envDefault ? "" : ` -c ${props.conn}`);
  return (
    <div class="agent-cmds">
      <pre class="cmd">
        <span class="cmd-line">
          <span class="prompt">$</span> runnel find -e {props.env}
          {c()}
          {props.defaultDb ? "" : " -d <db>"} users
        </span>
        <Show when={props.other}>
          <span class="cmd-line">
            <span class="prompt">$</span> runnel find -e {props.env}
            {c()} -d {props.other} accounts
          </span>
        </Show>
      </pre>
      <ul class="cmd-notes">
        <li>
          <Show
            when={props.envDefault}
            fallback={
              <>
                <code>-c {props.conn}</code> is needed: it isn't the default in {props.env}.
              </>
            }
          >
            <code>-c</code> can be left off: it's the default in {props.env}.
          </Show>
        </li>
        <li>
          <Show
            when={props.defaultDb}
            fallback={
              <>
                <code>-d</code> is always needed: there's no default database.
              </>
            }
          >
            <code>-d</code> can be left off for <code>{props.defaultDb}</code>.
          </Show>
        </li>
      </ul>
    </div>
  );
}
