import { createMemo, createSignal, Match, Show, Switch } from "solid-js";
import {
  applyTest,
  type Connection,
  fakeTest,
  inspectConnectionString,
  nameProblem,
  setState,
  state,
  type TestResult,
  toast,
  updateConn,
} from "./data";
import { go, href } from "./router";
import { Button, Dialog, Icon } from "./ui";

export type DialogState =
  | { kind: "rename-env"; envId: string }
  | { kind: "remove-env"; envId: string }
  | { kind: "rename-conn"; envId: string; connId: string }
  | { kind: "remove-conn"; envId: string; connId: string }
  | { kind: "replace"; envId: string; connId: string };

type Ids = { envId: string; connId: string };

export const [dialog, setDialog] = createSignal<DialogState | null>(null);
const close = () => setDialog(null);

const envById = (id: string) => state.envs.find((e) => e.id === id);
const connById = (envId: string, id: string) =>
  envById(envId)?.connections.find((c) => c.id === id);

export function Dialogs() {
  const d = () => dialog();
  return (
    <Switch>
      <Match when={d()?.kind === "rename-env" && (d() as { envId: string })}>
        {(x) => <RenameEnv envId={x().envId} />}
      </Match>
      <Match when={d()?.kind === "remove-env" && (d() as { envId: string })}>
        {(x) => <RemoveEnv envId={x().envId} />}
      </Match>
      <Match when={d()?.kind === "rename-conn" && (d() as Ids)}>
        {(x) => <RenameConn envId={x().envId} connId={x().connId} />}
      </Match>
      <Match when={d()?.kind === "remove-conn" && (d() as Ids)}>
        {(x) => <RemoveConn envId={x().envId} connId={x().connId} />}
      </Match>
      <Match when={d()?.kind === "replace" && (d() as Ids)}>
        {(x) => <ReplaceCredential envId={x().envId} connId={x().connId} />}
      </Match>
    </Switch>
  );
}

function NameField(props: {
  id: string;
  value: string;
  onInput: (v: string) => void;
  problem: string | null;
}) {
  return (
    <div class="field">
      <label for={props.id}>Name</label>
      <input
        id={props.id}
        class="input mono"
        value={props.value}
        autocomplete="off"
        spellcheck={false}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        ref={(el) => queueMicrotask(() => el.select())}
      />
      <Show when={props.problem}>
        <p class="field-error">{props.problem}</p>
      </Show>
    </div>
  );
}

function RenameEnv(props: { envId: string }) {
  const env = () => envById(props.envId);
  const [name, setName] = createSignal(() => envById(props.envId)?.name ?? "");
  const [tried, setTried] = createSignal(false);
  const problem = createMemo(() =>
    nameProblem(
      name(),
      state.envs.map((e) => e.name),
      env()?.name
    )
  );
  const save = () => {
    setTried(true);
    if (problem()) return;
    const next = name();
    setState((s) => {
      const t = s.envs.find((x) => x.id === props.envId);
      if (t) t.name = next;
    });
    close();
    toast(`Renamed to ${next}`);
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
      <NameField
        id="env-rename"
        value={name()}
        onInput={setName}
        problem={tried() ? problem() : null}
      />
    </Dialog>
  );
}

function RenameConn(props: Ids) {
  const env = () => envById(props.envId);
  const conn = () => connById(props.envId, props.connId);
  const [name, setName] = createSignal(() => connById(props.envId, props.connId)?.name ?? "");
  const [tried, setTried] = createSignal(false);
  const problem = createMemo(() =>
    nameProblem(name(), env()?.connections.map((c) => c.name) ?? [], conn()?.name)
  );
  const save = () => {
    setTried(true);
    const e = env();
    if (problem() || !e) return;
    const next = name();
    updateConn(props.connId, (c) => {
      c.name = next;
    });
    close();
    go(href.conn(e.name, next));
    toast(`Renamed to ${next}`);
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
      <NameField
        id="conn-rename"
        value={name()}
        onInput={setName}
        problem={tried() ? problem() : null}
      />
    </Dialog>
  );
}

function RemoveConn(props: Ids) {
  const env = () => envById(props.envId);
  const conn = () => connById(props.envId, props.connId);
  const remove = () => {
    const name = conn()?.name;
    setState((s) => {
      const t = s.envs.find((x) => x.id === props.envId);
      if (!t) return;
      t.connections = t.connections.filter((x) => x.id !== props.connId);
      if (t.defaultConnection === props.connId) t.defaultConnection = t.connections[0]?.id ?? null;
    });
    close();
    go(href.overview());
    toast(`Removed ${name}`);
  };
  return (
    <Dialog
      title={`Remove ${env()?.name} / ${conn()?.name}?`}
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" onClick={remove}>
            Remove
          </Button>
        </>
      }
    >
      <p>Its saved credential is deleted.</p>
    </Dialog>
  );
}

function RemoveEnv(props: { envId: string }) {
  const env = () => envById(props.envId);
  const names = () => env()?.connections.map((c) => c.name) ?? [];
  const remove = () => {
    const name = env()?.name;
    setState((s) => {
      s.envs = s.envs.filter((x) => x.id !== props.envId);
    });
    close();
    go(href.overview());
    toast(`Removed ${name}`);
  };
  return (
    <Dialog
      title={`Remove ${env()?.name}?`}
      onClose={close}
      footer={
        <>
          <Button kind="ghost" onClick={close}>
            Cancel
          </Button>
          <Button kind="danger" onClick={remove}>
            Remove
          </Button>
        </>
      }
    >
      <Show when={names().length > 0}>
        <p>
          {names().length === 1 ? "Its connection " : "Its connections "}
          <span class="mono">{names().join(", ")}</span>
          {names().length === 1 ? " and its credential are" : " and their credentials are"} deleted.
        </p>
      </Show>
    </Dialog>
  );
}

function ReplaceCredential(props: Ids) {
  const conn = () => connById(props.envId, props.connId);
  const [value, setValue] = createSignal("");
  const [reveal, setReveal] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<TestResult["error"] | null>(null);
  const bad = () => {
    const i = inspectConnectionString(value());
    return i && !i.ok ? i.error : null;
  };

  // Test first; keep the old credential if the new one fails.
  const save = async () => {
    if (!value().trim() || bad()) return;
    setFailed(null);
    setBusy(true);
    const result = await fakeTest("ok");
    setBusy(false);
    if (!result.ok) return setFailed(result.error ?? null);
    updateConn(props.connId, (c: Connection) => {
      c.fake = "ok";
      applyTest(c, result);
    });
    setValue("");
    close();
    toast("Credential replaced");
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
            disabled={!value().trim() || Boolean(bad()) || busy()}
            onClick={save}
          >
            {busy() ? "Testing…" : "Replace"}
          </Button>
        </>
      }
    >
      <div class="field">
        <label for="replace-uri">Connection string</label>
        <SecretInput
          id="replace-uri"
          value={value()}
          onInput={setValue}
          reveal={reveal()}
          onReveal={() => setReveal((r) => !r)}
        />
        <Show when={bad()}>
          <p class="field-error">{bad()}</p>
        </Show>
        <Show when={failed()}>
          {(f) => (
            <p class="field-error">
              <span class="mono">{f().code}</span> {f().message}
            </p>
          )}
        </Show>
      </div>
    </Dialog>
  );
}

export function SecretInput(props: {
  id: string;
  value: string;
  onInput: (v: string) => void;
  reveal: boolean;
  onReveal: () => void;
  placeholder?: string;
}) {
  return (
    <div class="secret-input">
      <input
        id={props.id}
        class="input mono"
        type={props.reveal ? "text" : "password"}
        autocomplete="off"
        spellcheck={false}
        placeholder={props.placeholder ?? "mongodb+srv://…"}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
      />
      <button
        type="button"
        class="icon-btn"
        aria-label={props.reveal ? "Hide" : "Show"}
        onClick={() => props.onReveal()}
      >
        <Icon name={props.reveal ? "eyeOff" : "eye"} />
      </button>
    </div>
  );
}
