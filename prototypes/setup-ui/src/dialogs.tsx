import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import {
  discovered,
  NAME_RE,
  proto,
  setState,
  setTestResult,
  state,
  TEST_STEPS,
  toast,
} from "./data";
import { go, href } from "./router";
import { Button, Dialog, Icon } from "./ui";

export type DialogState =
  | { kind: "new-env" }
  | { kind: "rename-env"; envId: string }
  | { kind: "remove-env"; envId: string }
  | { kind: "rename-conn"; envId: string; connId: string }
  | { kind: "remove-conn"; envId: string; connId: string }
  | { kind: "replace"; envId: string; connId: string };

export const [dialog, setDialog] = createSignal<DialogState | null>(null);
const close = () => setDialog(null);

const envById = (id: string) => state.envs.find((e) => e.id === id);
const connById = (envId: string, id: string) =>
  envById(envId)?.connections.find((c) => c.id === id);

export function Dialogs() {
  return (
    <Switch>
      <Match when={dialog()?.kind === "new-env"}>
        <NewEnv />
      </Match>
      <Match when={dialog()?.kind === "rename-env" && (dialog() as { envId: string })}>
        {(d) => <RenameEnv envId={d().envId} />}
      </Match>
      <Match when={dialog()?.kind === "remove-env" && (dialog() as { envId: string })}>
        {(d) => <RemoveEnv envId={d().envId} />}
      </Match>
      <Match
        when={dialog()?.kind === "rename-conn" && (dialog() as { envId: string; connId: string })}
      >
        {(d) => <RenameConn envId={d().envId} connId={d().connId} />}
      </Match>
      <Match
        when={dialog()?.kind === "remove-conn" && (dialog() as { envId: string; connId: string })}
      >
        {(d) => <RemoveConn envId={d().envId} connId={d().connId} />}
      </Match>
      <Match when={dialog()?.kind === "replace" && (dialog() as { envId: string; connId: string })}>
        {(d) => <ReplaceCredential envId={d().envId} connId={d().connId} />}
      </Match>
    </Switch>
  );
}

function nameProblem(value: string, taken: string[], current?: string) {
  if (!value) return "Enter a name.";
  if (!NAME_RE.test(value)) return "Use lowercase letters, digits and dashes.";
  if (value !== current && taken.includes(value)) return `“${value}” is already used here.`;
  return null;
}

function NameInput(props: {
  id: string;
  label: string;
  value: string;
  onInput: (v: string) => void;
  problem: string | null;
  touched: boolean;
}) {
  return (
    <div class="field">
      <label for={props.id}>{props.label}</label>
      <input
        id={props.id}
        class="input mono"
        value={props.value}
        autocomplete="off"
        spellcheck={false}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        ref={(el) => queueMicrotask(() => el.select())}
      />
      <Show when={props.touched && props.problem}>
        <p class="field-error">{props.problem}</p>
      </Show>
    </div>
  );
}

function NewEnv() {
  const [name, setName] = createSignal("");
  const [touched, setTouched] = createSignal(false);
  const problem = createMemo(() =>
    nameProblem(
      name(),
      state.envs.map((e) => e.name)
    )
  );
  const save = () => {
    setTouched(true);
    if (problem()) return;
    const n = name();
    setState((s) => {
      s.envs.push({ id: `env-${Date.now()}`, name: n, defaultConnection: null, connections: [] });
    });
    close();
    go(href.add(n));
  };
  return (
    <Dialog
      title="New environment"
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" onClick={save}>
            Create and add a connection
          </Button>
        </>
      }
    >
      <p class="muted">
        An environment groups connections, like <code>work</code> or <code>personal</code>. Agents
        pass it as <code>-e</code>.
      </p>
      <NameInput
        id="env-name"
        label="Name"
        value={name()}
        onInput={setName}
        problem={problem()}
        touched={touched()}
      />
    </Dialog>
  );
}

function RenameEnv(props: { envId: string }) {
  const env = () => envById(props.envId);
  const [name, setName] = createSignal(() => envById(props.envId)?.name ?? "");
  const [touched, setTouched] = createSignal(false);
  const problem = createMemo(() =>
    nameProblem(
      name(),
      state.envs.map((e) => e.name),
      env()?.name
    )
  );
  const save = () => {
    setTouched(true);
    const e = env();
    if (problem() || !e) return;
    const old = e.name;
    const next = name();
    setState((s) => {
      const t = s.envs.find((x) => x.id === props.envId);
      if (t) t.name = next;
    });
    close();
    toast(`Renamed ${old} to ${next}.`, { code: `-e ${next}` });
  };
  return (
    <Dialog
      title="Rename environment"
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" onClick={save}>
            Rename
          </Button>
        </>
      }
    >
      <NameInput
        id="env-rename"
        label="Name"
        value={name()}
        onInput={setName}
        problem={problem()}
        touched={touched()}
      />
      <p class="note">
        Agents that pass <code>-e {env()?.name}</code> will need the new name. The old one stops
        working; there are no aliases.
      </p>
    </Dialog>
  );
}

function RenameConn(props: { envId: string; connId: string }) {
  const env = () => envById(props.envId);
  const conn = () => connById(props.envId, props.connId);
  const [name, setName] = createSignal(() => connById(props.envId, props.connId)?.name ?? "");
  const [touched, setTouched] = createSignal(false);
  const problem = createMemo(() =>
    nameProblem(name(), env()?.connections.map((c) => c.name) ?? [], conn()?.name)
  );
  const save = () => {
    setTouched(true);
    const e = env();
    const c = conn();
    if (problem() || !e || !c) return;
    const next = name();
    const old = c.name;
    setState((s) => {
      const t = s.envs
        .find((x) => x.id === props.envId)
        ?.connections.find((x) => x.id === props.connId);
      if (t) t.name = next;
    });
    close();
    go(href.conn(e.name, next));
    toast(`Renamed ${old} to ${next}.`, { code: `-c ${next}` });
  };
  return (
    <Dialog
      title="Rename connection"
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" onClick={save}>
            Rename
          </Button>
        </>
      }
    >
      <NameInput
        id="conn-rename"
        label={`Name in ${env()?.name}`}
        value={name()}
        onInput={setName}
        problem={problem()}
        touched={touched()}
      />
      <p class="note">
        The credential stays as it is. Agents that pass <code>-c {conn()?.name}</code> will need the
        new name.
      </p>
    </Dialog>
  );
}

function ConfirmName(props: { name: string; value: string; onInput: (v: string) => void }) {
  return (
    <Show when={proto.confirmStyle === "typed"}>
      <div class="field">
        <label for="confirm-name">
          Type <code>{props.name}</code> to confirm
        </label>
        <input
          id="confirm-name"
          class="input mono"
          autocomplete="off"
          spellcheck={false}
          value={props.value}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
      </div>
    </Show>
  );
}

function RemoveConn(props: { envId: string; connId: string }) {
  const env = () => envById(props.envId);
  const conn = () => connById(props.envId, props.connId);
  const [typed, setTyped] = createSignal("");
  const ready = () => proto.confirmStyle === "simple" || typed() === conn()?.name;
  const isDefault = () => env()?.defaultConnection === props.connId;
  const others = () => env()?.connections.filter((c) => c.id !== props.connId) ?? [];
  const remove = () => {
    const e = env();
    const c = conn();
    if (!ready() || !e || !c) return;
    setState((s) => {
      const t = s.envs.find((x) => x.id === props.envId);
      if (!t) return;
      t.connections = t.connections.filter((x) => x.id !== props.connId);
      if (t.defaultConnection === props.connId) t.defaultConnection = t.connections[0]?.id ?? null;
    });
    close();
    go(href.overview());
    toast(`Removed ${c.name} from ${e.name}. Its credential is gone from the keychain.`);
  };
  return (
    <Dialog
      title={`Remove ${conn()?.name}?`}
      tone="danger"
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" disabled={!ready()} onClick={remove}>
            Remove connection
          </Button>
        </>
      }
    >
      <ul class="consequences">
        <li>
          Deletes the saved credential from the OS keychain. You'd need the connection string to add
          it back.
        </li>
        <li>
          Agents that use{" "}
          <code>
            -e {env()?.name} -c {conn()?.name}
          </code>{" "}
          get <code>UNKNOWN_CONNECTION</code>.
        </li>
        <Show when={isDefault() && others().length > 0}>
          <li>
            <code>{others()[0]?.name}</code> becomes the default connection for{" "}
            <code>{env()?.name}</code>.
          </li>
        </Show>
        <li>Past operations stay in the history.</li>
      </ul>
      <ConfirmName name={conn()?.name ?? ""} value={typed()} onInput={setTyped} />
    </Dialog>
  );
}

function RemoveEnv(props: { envId: string }) {
  const env = () => envById(props.envId);
  const [typed, setTyped] = createSignal("");
  const ready = () => proto.confirmStyle === "simple" || typed() === env()?.name;
  const count = () => env()?.connections.length ?? 0;
  const remove = () => {
    const e = env();
    if (!ready() || !e) return;
    setState((s) => {
      s.envs = s.envs.filter((x) => x.id !== props.envId);
    });
    close();
    go(href.overview());
    toast(`Removed ${e.name}.`);
  };
  return (
    <Dialog
      title={`Remove ${env()?.name}?`}
      tone="danger"
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" disabled={!ready()} onClick={remove}>
            {count()
              ? `Remove environment and ${count()} connection${count() > 1 ? "s" : ""}`
              : "Remove environment"}
          </Button>
        </>
      }
    >
      <Show when={count() > 0} fallback={<p class="muted">This environment has no connections.</p>}>
        <p>These connections and their saved credentials are removed too:</p>
        <ul class="chips-list">
          <For each={env()?.connections ?? []}>{(c) => <li class="mono">{c.name}</li>}</For>
        </ul>
      </Show>
      <ul class="consequences">
        <li>
          Agents that pass <code>-e {env()?.name}</code> get <code>UNKNOWN_ENVIRONMENT</code>.
        </li>
      </ul>
      <ConfirmName name={env()?.name ?? ""} value={typed()} onInput={setTyped} />
    </Dialog>
  );
}

function ReplaceCredential(props: { envId: string; connId: string }) {
  const env = () => envById(props.envId);
  const conn = () => connById(props.envId, props.connId);
  const [value, setValue] = createSignal("");
  const [reveal, setReveal] = createSignal(false);
  const [testFirst, setTestFirst] = createSignal(true);
  const [step, setStep] = createSignal(-1);
  const [failed, setFailed] = createSignal<string | null>(null);
  const bad = () =>
    value().trim() && !/^mongodb(\+srv)?:\/\//.test(value().trim())
      ? "A MongoDB string starts with mongodb:// or mongodb+srv://"
      : null;

  const commit = () => {
    const c = conn();
    const e = env();
    if (!c || !e) return;
    setState((s) => {
      const t = s.envs
        .find((x) => x.id === props.envId)
        ?.connections.find((x) => x.id === props.connId);
      if (!t) return;
      t.credentialSavedAt = Date.now();
      t.fake = "ok";
      if (testFirst()) {
        setTestResult(t, { ok: true, at: Date.now(), ms: 131, version: "MongoDB 8.0.4" });
        if (!t.databases) t.databases = discovered(t.defaultDb);
      }
    });
    setValue("");
    close();
    toast(`Replaced the credential for ${c.name}. The old one is deleted.`);
  };

  const save = async () => {
    if (!value().trim() || bad()) return;
    setFailed(null);
    if (!testFirst()) return commit();
    const fail = proto.failNextTest;
    for (let i = 0; i < TEST_STEPS.length; i++) {
      setStep(i);
      await new Promise((r) => setTimeout(r, fail && i === 1 ? 1200 : 220));
      if (fail && i === 1) {
        setFailed("No response from the host within 10 seconds.");
        setStep(-1);
        return;
      }
    }
    setStep(TEST_STEPS.length);
    await new Promise((r) => setTimeout(r, 350));
    commit();
  };

  return (
    <Dialog
      title={`Replace credential · ${conn()?.name}`}
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            kind="primary"
            icon="key"
            disabled={!value().trim() || Boolean(bad()) || step() >= 0}
            onClick={save}
          >
            {testFirst() ? "Test and replace" : "Replace"}
          </Button>
        </>
      }
    >
      <p class="muted">
        Paste the new connection string for <code>{env()?.name}</code> / <code>{conn()?.name}</code>
        . Name, default database and history stay the same.
      </p>
      <div class="field">
        <label for="replace-uri">New connection string</label>
        <div class="secret-input">
          <input
            id="replace-uri"
            class="input mono"
            type={reveal() ? "text" : "password"}
            autocomplete="off"
            spellcheck={false}
            placeholder="mongodb+srv://…"
            value={value()}
            onInput={(e) => setValue(e.currentTarget.value)}
          />
          <button
            type="button"
            class="icon-btn"
            aria-label={reveal() ? "Hide" : "Show while typing"}
            onClick={() => setReveal((r) => !r)}
          >
            <Icon name={reveal() ? "eyeOff" : "eye"} />
          </button>
        </div>
        <Show when={bad()}>
          <p class="field-error">{bad()}</p>
        </Show>
      </div>
      <label class="check">
        <input
          type="checkbox"
          checked={testFirst()}
          onChange={(e) => setTestFirst(e.currentTarget.checked)}
        />
        <span>Test it first, and keep the old credential if the test fails</span>
      </label>
      <Show when={step() >= 0}>
        <ol class="steps steps-inline">
          <For each={TEST_STEPS as unknown as string[]}>
            {(s, i) => (
              <li class={i() < step() ? "step-done" : i() === step() ? "step-run" : "step-wait"}>
                {s}
              </li>
            )}
          </For>
        </ol>
      </Show>
      <Show when={failed()}>
        <div class="callout callout-error">
          <Icon name="alert" />
          <div>
            <strong>{failed()}</strong>
            <p>Nothing changed. The old credential is still saved.</p>
          </div>
        </div>
      </Show>
    </Dialog>
  );
}
