import { createMemo, createSignal, For, Show } from "solid-js";
import { inspectConnectionString, nameProblem, runTest, setState, state, toast } from "../data";
import { SecretInput } from "../dialogs";
import { go, href } from "../router";
import { Button, Icon } from "../ui";

const NEW = "__new";

export function AddConnection(props: { env: string | null }) {
  const [envChoice, setEnvChoice] = createSignal<string>(
    () => props.env ?? state.envs[0]?.name ?? NEW
  );
  const [newEnv, setNewEnv] = createSignal("");
  const [uri, setUri] = createSignal("");
  const [reveal, setReveal] = createSignal(false);
  const [nameEdit, setNameEdit] = createSignal<string | null>(null);
  const [tried, setTried] = createSignal(false);

  const info = createMemo(() => inspectConnectionString(uri()));
  const isNew = () => envChoice() === NEW;
  const envName = () => (isNew() ? newEnv().trim() : envChoice());
  const name = () => {
    const i = info();
    return nameEdit() ?? (i?.ok ? i.suggested : "");
  };

  const problems = createMemo(() => {
    const p: { env?: string; uri?: string; name?: string } = {};
    if (isNew()) {
      p.env =
        nameProblem(
          newEnv().trim(),
          state.envs.map((e) => e.name)
        ) ?? undefined;
    }
    const i = info();
    if (!i) p.uri = "Paste a connection string.";
    else if (!i.ok) p.uri = i.error;
    const taken = state.envs.find((e) => e.name === envName())?.connections.map((c) => c.name);
    p.name = nameProblem(name(), taken ?? []) ?? undefined;
    return p;
  });
  const err = (k: "env" | "uri" | "name") => (tried() ? problems()[k] : undefined);

  const save = () => {
    setTried(true);
    const p = problems();
    const i = info();
    if (p.env || p.uri || p.name || !i?.ok) return;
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
        host: i.host,
        defaultDb: i.defaultDb,
        databases: null,
        lastTest: null,
        fake: "ok",
      });
      if (!e.defaultConnection) e.defaultConnection = id;
    });
    setUri("");
    go(href.conn(env, connName));
    toast("Connection saved");
    runTest(id);
  };

  return (
    <div class="page page-narrow">
      <a class="back" href={href.overview()}>
        <Icon name="back" /> Connections
      </a>
      <header class="page-head">
        <h1>Add connection</h1>
      </header>

      <form
        class="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <fieldset class="field">
          <legend>Environment</legend>
          <div class="segmented">
            <For each={state.envs}>
              {(e) => (
                <label class={`seg ${envChoice() === e.name ? "seg-on" : ""}`}>
                  <input
                    type="radio"
                    name="env"
                    checked={envChoice() === e.name}
                    onChange={() => setEnvChoice(e.name)}
                  />
                  <span class="mono">{e.name}</span>
                </label>
              )}
            </For>
            <label class={`seg ${isNew() ? "seg-on" : ""}`}>
              <input type="radio" name="env" checked={isNew()} onChange={() => setEnvChoice(NEW)} />
              <Icon name="plus" size={14} />
              <span>New</span>
            </label>
          </div>
          <Show when={isNew()}>
            <input
              class="input mono"
              placeholder="environment name"
              aria-label="New environment name"
              autocomplete="off"
              spellcheck={false}
              value={newEnv()}
              onInput={(e) => setNewEnv(e.currentTarget.value)}
              ref={(el) => queueMicrotask(() => el.focus())}
            />
          </Show>
          <Show when={err("env")}>
            <p class="field-error">{err("env")}</p>
          </Show>
        </fieldset>

        <div class="field">
          <label for="uri">Connection string</label>
          <SecretInput
            id="uri"
            value={uri()}
            onInput={setUri}
            reveal={reveal()}
            onReveal={() => setReveal((r) => !r)}
          />
          <Show
            when={
              err("uri") ?? (info() && !info()?.ok ? (info() as { error: string }).error : null)
            }
          >
            {(m) => <p class="field-error">{m()}</p>}
          </Show>
        </div>

        <div class="field">
          <label for="conn-name">Name</label>
          <input
            id="conn-name"
            class="input mono"
            autocomplete="off"
            spellcheck={false}
            value={name()}
            onInput={(e) => setNameEdit(e.currentTarget.value)}
          />
          <Show when={err("name")}>
            <p class="field-error">{err("name")}</p>
          </Show>
        </div>

        <div class="form-foot">
          <a class="btn btn-ghost" href={href.overview()}>
            <span>Cancel</span>
          </a>
          <Button kind="primary" type="submit">
            Save
          </Button>
        </div>
      </form>
    </div>
  );
}
