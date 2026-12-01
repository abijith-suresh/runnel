import { createMemo, createSignal, Show } from "solid-js";
import { inspectConnectionString, nameProblem, runTest, setState, state } from "../data";
import {
  Button,
  ButtonLink,
  ChoiceChips,
  Icon,
  Page,
  PageHeader,
  Panel,
  SecretField,
  TextField,
  toast,
} from "../kit";
import { go, href } from "../router";

const NEW = "__new";

export function AddConnection(props: { env: string | null }) {
  const [envChoice, setEnvChoice] = createSignal<string>(
    () => props.env ?? state.envs[0]?.name ?? NEW
  );
  const [newEnv, setNewEnv] = createSignal("");
  const [uri, setUri] = createSignal("");
  const [nameEdit, setNameEdit] = createSignal<string | null>(null);
  const [tried, setTried] = createSignal(false);
  let form: HTMLFormElement | undefined;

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
      const e = nameProblem(
        newEnv().trim(),
        state.envs.map((x) => x.name)
      );
      if (e) p.env = e;
    }
    const i = info();
    if (!i) p.uri = "Paste a connection string.";
    else if (!i.ok) p.uri = i.error;
    const taken = state.envs.find((e) => e.name === envName())?.connections.map((c) => c.name);
    const n = nameProblem(name(), taken ?? []);
    if (n) p.name = n;
    return p;
  });
  const err = (k: "env" | "uri" | "name") => {
    if (tried()) return problems()[k];
    // A pasted string that is clearly wrong is worth flagging before Save.
    if (k === "uri" && info() && !info()?.ok) return problems().uri;
    return undefined;
  };

  const save = () => {
    setTried(true);
    const p = problems();
    const i = info();
    if (p.env || p.uri || p.name || !i?.ok) {
      setTimeout(() => form?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    const env = envName();
    const connName = name();
    const id = `c-${Date.now()}`;
    setState((s) => {
      let e = s.envs.find((x) => x.name === env);
      if (!e) {
        s.envs.push({ id: `env-${Date.now()}`, name: env, connections: [] });
        e = s.envs[s.envs.length - 1];
      }
      e?.connections.push({
        id,
        name: connName,
        host: i.host,
        databases: null,
        lastTest: null,
        fake: "ok",
      });
    });
    setUri("");
    go(href.conn(env, connName));
    toast("Connection saved");
    runTest(id);
  };

  return (
    <Page>
      <PageHeader
        eyebrow={
          <a href={href.overview()} class="inline-flex items-center gap-1 hover:text-fg">
            <Icon name="arrow-left" size={14} />
            Connections
          </a>
        }
        title="Add connection"
      />
      <Panel class="max-w-2xl" aria-label="New connection">
        <form
          ref={form}
          novalidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div class="flex flex-col gap-5 p-4">
            <div class="flex flex-col gap-2">
              <ChoiceChips
                label="Environment"
                value={envChoice()}
                onChange={setEnvChoice}
                options={[
                  ...state.envs.map((e) => ({ value: e.name, label: e.name, mono: true })),
                  {
                    value: NEW,
                    label: (
                      <>
                        <Icon name="plus" size={14} />
                        New
                      </>
                    ),
                  },
                ]}
              />
              <Show when={isNew()}>
                <TextField
                  aria-label="New environment name"
                  placeholder="environment name"
                  mono
                  autofocus
                  value={newEnv()}
                  onChange={setNewEnv}
                  error={err("env")}
                />
              </Show>
            </div>
            <SecretField
              label="Connection string"
              placeholder="mongodb+srv://…"
              value={uri()}
              onChange={setUri}
              error={err("uri")}
            />
            <TextField
              label="Name"
              mono
              value={name()}
              onChange={setNameEdit}
              error={err("name")}
            />
          </div>
          <div class="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
            <ButtonLink variant="ghost" href={href.overview()}>
              Cancel
            </ButtonLink>
            <Button variant="primary" type="submit">
              Save
            </Button>
          </div>
        </form>
      </Panel>
    </Page>
  );
}
