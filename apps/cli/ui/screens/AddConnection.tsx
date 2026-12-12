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
} from "@runnel/ui";
import { createMemo, createSignal, Show, untrack } from "solid-js";
import { ApiError, data, operate } from "../api";
import { enter, freeName, inspectConnectionString, nameProblem, runTest } from "../model";
import { go, href } from "../router";

// "+" is not allowed in catalog names, so no environment can collide with this choice.
const NEW = "+new";

export function AddConnection(props: { env: string | null }) {
  const environments = () => data.config?.environments ?? [];
  // Follows the ?env= link only; a catalog refresh must not undo the user's choice.
  const [envChoice, setEnvChoice] = createSignal<string>(
    () => props.env ?? untrack(() => environments()[0]?.name) ?? NEW
  );
  const [newEnv, setNewEnv] = createSignal("");
  const [uri, setUri] = createSignal("");
  const [nameEdit, setNameEdit] = createSignal<string | null>(null);
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  let form: HTMLFormElement | undefined;

  const info = createMemo(() => inspectConnectionString(uri()));
  const isNew = () => envChoice() === NEW;
  const envName = () => (isNew() ? newEnv().trim() : envChoice());
  const taken = () =>
    environments()
      .find((e) => e.name === envName())
      ?.connections.map((c) => c.name) ?? [];
  const name = () => {
    const i = info();
    return nameEdit() ?? (i?.ok ? freeName(i.suggested, taken()) : "");
  };

  const problems = createMemo(() => {
    const p: { env?: string; uri?: string; name?: string } = {};
    if (isNew()) {
      const e = nameProblem(
        newEnv().trim(),
        environments().map((x) => x.name)
      );
      if (e) p.env = e;
    }
    const i = info();
    if (!i) p.uri = "Paste a connection string.";
    else if (!i.ok) p.uri = i.error;
    const n = nameProblem(name(), taken());
    if (n) p.name = n;
    return p;
  });
  const err = (k: "env" | "uri" | "name") => {
    if (k === "uri" && failed()) return failed();
    if (tried()) return problems()[k];
    // A pasted string that is clearly wrong is worth flagging before Save.
    if (k === "uri" && info() && !info()?.ok) return problems().uri;
    return undefined;
  };

  const save = async () => {
    setTried(true);
    setFailed(null);
    const p = problems();
    if (p.env || p.uri || p.name) {
      setTimeout(() => form?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    if (busy()) return;
    const env = envName();
    const connection = name();
    setBusy(true);
    try {
      await operate({ action: "registerConnection", env, connection, uri: uri().trim() });
      setUri("");
      go(href.conn(env, connection));
      toast(`Saved ${connection}. Testing it now.`);
      void runTest(env, connection);
    } catch (cause) {
      setFailed(cause instanceof ApiError ? cause.message : "The connection was not saved.");
    } finally {
      setBusy(false);
    }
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
      <Panel class={`max-w-2xl ${enter(0)}`} aria-label="New connection">
        <form
          ref={form}
          novalidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div class="flex flex-col gap-5 p-4">
            <div class="flex flex-col gap-2">
              <ChoiceChips
                label="Environment"
                value={envChoice()}
                onChange={setEnvChoice}
                options={[
                  ...environments().map((e) => ({ value: e.name, label: e.name, mono: true })),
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
                  class={enter(0)}
                  aria-label="New environment name"
                  placeholder="environment name"
                  mono
                  autofocus={environments().length > 0}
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
              onChange={(next) => {
                setUri(next);
                setFailed(null);
              }}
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
            <Button variant="primary" type="submit" disabled={busy()}>
              {busy() ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </Panel>
    </Page>
  );
}
