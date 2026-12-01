import { createMemo, createSignal, For, Show } from "solid-js";
import { inspectConnectionString, NAME_RE, runTest, setState, state, toast } from "../data";
import { go, href } from "../router";
import { Button, Icon } from "../ui";

const PROVIDERS = [
  { id: "mongodb", label: "MongoDB", ready: true },
  { id: "postgres", label: "PostgreSQL", ready: false },
  { id: "mysql", label: "MySQL", ready: false },
] as const;

export function AddConnection(props: { env: string | null }) {
  const [envChoice, setEnvChoice] = createSignal<string>(
    () => props.env ?? state.envs[0]?.name ?? "__new"
  );
  const [newEnv, setNewEnv] = createSignal("");
  const [uri, setUri] = createSignal("");
  const [reveal, setReveal] = createSignal(false);
  const [nameEdit, setNameEdit] = createSignal<string | null>(null);
  const [submitted, setSubmitted] = createSignal(false);

  const info = createMemo(() => inspectConnectionString(uri()));
  const envName = () => (envChoice() === "__new" ? newEnv().trim() : envChoice());
  const suggested = () => {
    const i = info();
    return i?.ok ? i.suggested : "";
  };
  const name = () => nameEdit() ?? suggested();
  const existing = () =>
    state.envs.find((e) => e.name === envName())?.connections.map((c) => c.name) ?? [];

  const problems = createMemo(() => {
    const p: Record<string, string> = {};
    if (envChoice() === "__new") {
      if (!newEnv().trim()) p.env = "Name the new environment.";
      else if (!NAME_RE.test(newEnv().trim())) p.env = "Use lowercase letters, digits and dashes.";
      else if (state.envs.some((e) => e.name === newEnv().trim()))
        p.env = "That environment already exists. Pick it above.";
    }
    const i = info();
    if (!uri().trim()) p.uri = "Paste a connection string.";
    else if (i && !i.ok) p.uri = i.error;
    if (!name()) p.name = "Name the connection.";
    else if (!NAME_RE.test(name())) p.name = "Use lowercase letters, digits and dashes.";
    else if (existing().includes(name()))
      p.name = `${envName() || "This environment"} already has a connection called ${name()}.`;
    return p;
  });

  const save = () => {
    setSubmitted(true);
    if (Object.keys(problems()).length) return;
    const i = info();
    if (!i?.ok) return;
    const env = envName();
    const connName = name();
    const id = `c-${Date.now()}`;
    setState((s) => {
      let e = s.envs.find((x) => x.name === env);
      if (!e) {
        s.envs.push({
          id: `env-${Date.now()}`,
          name: env,
          defaultConnection: null,
          connections: [],
        });
        e = s.envs[s.envs.length - 1];
      }
      e.connections.push({
        id,
        name: connName,
        provider: "mongodb",
        host: i.host,
        credentialSavedAt: Date.now(),
        defaultDb: i.defaultDb,
        databases: null,
        lastTest: null,
        lastUsedAt: null,
        fake: "ok",
      });
      if (!e.defaultConnection) e.defaultConnection = id;
    });
    setUri("");
    go(href.conn(env, connName));
    toast("Saved to the OS keychain. The connection string won't be shown again.");
    setTimeout(() => runTest(id), 250);
  };

  const err = (k: string) => (submitted() ? problems()[k] : undefined);

  return (
    <div class="page page-narrow">
      <a class="back" href={href.overview()}>
        <Icon name="back" /> Connections
      </a>
      <header class="page-head">
        <div>
          <h1>Add a connection</h1>
          <p class="lede">
            One connection string reaches every database its user can see. You'll pick a default
            after the test.
          </p>
        </div>
      </header>

      <form
        class="form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <fieldset class="form-step">
          <legend>
            <span class="step-no">1</span> Environment
          </legend>
          <div class="segmented" role="radiogroup" aria-label="Environment">
            <For each={state.envs}>
              {(e) => (
                <label class={`seg ${envChoice() === e.name ? "seg-on" : ""}`}>
                  <input
                    type="radio"
                    name="env"
                    value={e.name}
                    checked={envChoice() === e.name}
                    onChange={() => setEnvChoice(e.name)}
                  />
                  <span class="mono">{e.name}</span>
                </label>
              )}
            </For>
            <label class={`seg seg-new ${envChoice() === "__new" ? "seg-on" : ""}`}>
              <input
                type="radio"
                name="env"
                value="__new"
                checked={envChoice() === "__new"}
                onChange={() => setEnvChoice("__new")}
              />
              <Icon name="plus" size={14} />
              <span>New</span>
            </label>
          </div>
          <Show when={envChoice() === "__new"}>
            <input
              class="input mono"
              placeholder="e.g. client-acme"
              aria-label="New environment name"
              value={newEnv()}
              onInput={(e) => setNewEnv(e.currentTarget.value)}
            />
          </Show>
          <Show when={err("env")}>
            <p class="field-error">{err("env")}</p>
          </Show>
        </fieldset>

        <fieldset class="form-step">
          <legend>
            <span class="step-no">2</span> Database type
          </legend>
          <div class="providers">
            <For each={PROVIDERS}>
              {(p) => (
                <label
                  class={`provider-tile ${p.ready ? "" : "provider-later"} ${p.id === "mongodb" ? "provider-on" : ""}`}
                >
                  <input
                    type="radio"
                    name="provider"
                    value={p.id}
                    checked={p.id === "mongodb"}
                    disabled={!p.ready}
                  />
                  <span class="provider-name">{p.label}</span>
                  <span class="provider-sub">{p.ready ? "Ready" : "Coming later"}</span>
                </label>
              )}
            </For>
          </div>
        </fieldset>

        <fieldset class="form-step">
          <legend>
            <span class="step-no">3</span> Connection string
          </legend>
          <div class="secret-input secret-input-lg">
            <Icon name="lock" />
            <input
              id="uri"
              class="input mono"
              type={reveal() ? "text" : "password"}
              autocomplete="off"
              spellcheck={false}
              placeholder="mongodb+srv://user:password@cluster.example.net/app"
              aria-label="Connection string"
              value={uri()}
              onInput={(e) => setUri(e.currentTarget.value)}
            />
            <button
              type="button"
              class="icon-btn"
              aria-label={reveal() ? "Hide" : "Show while typing"}
              title={reveal() ? "Hide" : "Show while typing"}
              onClick={() => setReveal((r) => !r)}
            >
              <Icon name={reveal() ? "eyeOff" : "eye"} />
            </button>
          </div>
          <Show
            when={info()?.ok && info()}
            fallback={
              <Show
                when={err("uri") || (info() && !info()?.ok && (info() as { error: string }).error)}
                fallback={
                  <p class="hint">
                    Stored in the OS keychain when you save. After that it's never displayed, here
                    or to agents.
                  </p>
                }
              >
                <p class="field-error">{err("uri") || (info() as { error: string }).error}</p>
              </Show>
            }
          >
            {(i) => {
              const ok = () =>
                i() as Extract<ReturnType<typeof inspectConnectionString>, { ok: true }>;
              return (
                <dl class="detected">
                  <div>
                    <dt>Host</dt>
                    <dd class="mono">{ok().host}</dd>
                  </div>
                  <div>
                    <dt>Sign-in</dt>
                    <dd>{ok().hasUser ? "user and password included" : "none in the string"}</dd>
                  </div>
                  <div>
                    <dt>Default database</dt>
                    <dd class="mono">{ok().defaultDb ?? "none, pick after testing"}</dd>
                  </div>
                </dl>
              );
            }}
          </Show>
        </fieldset>

        <fieldset class="form-step">
          <legend>
            <span class="step-no">4</span> Name
          </legend>
          <div class="name-preview">
            <span class="mono muted">{envName() || "…"} /</span>
            <input
              class="input mono"
              placeholder={suggested() || "atlas-main"}
              aria-label="Connection name"
              value={name()}
              onInput={(e) => setNameEdit(e.currentTarget.value)}
            />
          </div>
          <Show
            when={err("name")}
            fallback={
              <p class="hint">
                Suggested from the host. Agents use it as <code>-c {name() || "name"}</code>.
              </p>
            }
          >
            <p class="field-error">{err("name")}</p>
          </Show>
        </fieldset>

        <div class="form-foot">
          <p class="muted small">
            Saving doesn't need the database to be reachable. Runnel tests it right after.
          </p>
          <div class="page-actions">
            <a class="btn btn-ghost" href={href.overview()}>
              <span>Cancel</span>
            </a>
            <Button kind="primary" type="submit" icon="lock">
              Save connection
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
