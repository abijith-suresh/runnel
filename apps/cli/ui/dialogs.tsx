import { Button, Dialog, Icon, SecretField, TextField, toast } from "@runnel/ui";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { call, environments } from "./api";
import {
  createCredentialField,
  enter,
  forgetTests,
  inspectConnectionString,
  nameProblem,
} from "./model";
import { go, href, route } from "./router";
import { clearBrowse } from "./screens/Browse";

type Target = { env: string; conn?: string };
type DialogState =
  | (Target & { kind: "rename" | "remove" })
  | { kind: "replace"; env: string; conn: string };

const [dialog, setDialog] = createSignal<DialogState | null>(null);

export { setDialog };

const close = () => {
  setDialog(null);
};
const connections = (env: string) =>
  environments()
    .find((e) => e.name === env)
    ?.connections.map((c) => c.name) ?? [];

// Names can be reused after a rename or removal, and rotation can change the data they reach.
function forget(env: string, conn?: string) {
  forgetTests(env, conn);
  clearBrowse(env, conn);
}

export function Dialogs() {
  createEffect(route, close);
  onCleanup(close);
  return (
    <Show when={dialog()} keyed>
      {(d) => {
        if (d.kind === "replace") return <ReplaceDialog env={d.env} conn={d.conn} />;
        if (d.kind === "rename") return <RenameDialog env={d.env} conn={d.conn} />;
        return <RemoveDialog env={d.env} conn={d.conn} />;
      }}
    </Show>
  );
}

function RenameDialog({ env, conn }: Target) {
  const current = conn ?? env;
  const [name, setName] = createSignal(current);
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  const problem = () =>
    nameProblem(name(), conn ? connections(env) : environments().map((e) => e.name), current);
  const save = async () => {
    setTried(true);
    if (problem() || busy()) return;
    const next = name();
    if (next === current) return close();
    setBusy(true);
    setFailed(null);
    const reply = conn
      ? await call("connection rename", { env, connection: conn, name: next })
      : await call("environment rename", { env, name: next });
    setBusy(false);
    if (!reply.ok) return setFailed(reply.error.message);
    forget(env, conn);
    const r = route();
    if (conn && r.name === "connection" && r.env === env && r.conn === conn)
      go(href.conn(env, next));
    close();
    toast(`Renamed to ${next}`);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={conn ? "Rename connection" : "Rename environment"}
      onSubmit={() => void save()}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy()}>
            {busy() ? "Renaming…" : "Rename"}
          </Button>
        </>
      }
    >
      <TextField
        label="Name"
        mono
        value={name()}
        onChange={setName}
        error={failed() ?? (tried() && problem())}
      />
    </Dialog>
  );
}

function RemoveDialog({ env, conn }: Target) {
  const names = () => connections(env);
  const count = () => names().length;
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  const remove = async () => {
    if (busy()) return;
    setBusy(true);
    setFailed(null);
    const reply = conn
      ? await call("connection remove", { env, connection: conn })
      : await call("environment remove", { env });
    setBusy(false);
    if (!reply.ok) return setFailed(reply.error.message);
    forget(env, conn);
    toast(`Removed ${conn ?? env}`);
    close();
    go(href.overview());
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={
        <span class="font-mono text-[0.85rem]">
          Remove {env}
          {conn && ` / ${conn}`}?
        </span>
      }
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy()} onClick={() => void remove()}>
            {busy() ? "Removing…" : "Remove"}
          </Button>
        </>
      }
    >
      <Show when={!conn} fallback={<p>Its saved credential is deleted.</p>}>
        <Show when={count() > 0} fallback={<p>It has no connections.</p>}>
          <p>
            {count() === 1 ? "Its connection " : "Its connections "}
            <span class="font-mono text-fg">{names().join(", ")}</span>
            {count() === 1 ? " and its credential are" : " and their credentials are"} deleted.
          </p>
        </Show>
      </Show>
      <Show when={failed()}>
        {(text) => (
          <p role="alert" class={`mt-3 flex items-start gap-1.5 text-sm text-danger ${enter(0)}`}>
            <Icon name="alert" size={14} class="mt-0.5" />
            {text()}
          </p>
        )}
      </Show>
    </Dialog>
  );
}

function ReplaceDialog({ env, conn }: { env: string; conn: string }) {
  const [value, setValue, field] = createCredentialField();
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  const save = async () => {
    if (busy()) return;
    const info = inspectConnectionString(value());
    if (!info) return setFailed("Paste a connection string.");
    if (!info.ok) return setFailed(info.error);
    setBusy(true);
    const reply = await call("connection rotate", { env, connection: conn, uri: value().trim() });
    setBusy(false);
    if (!reply.ok) return setFailed(reply.error.message);
    forget(env, conn);
    close();
    toast("Credential replaced");
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy() && close()}
      title={
        <>
          Replace credential · <span class="font-mono text-[0.85rem]">{conn}</span>
        </>
      }
      onSubmit={() => void save()}
      class="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy()}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy()}>
            {busy() ? "Testing…" : "Replace"}
          </Button>
        </>
      }
    >
      <SecretField
        ref={field}
        label="Connection string"
        placeholder="mongodb+srv://…"
        readOnly={busy()}
        value={value()}
        onChange={(next) => {
          setValue(next);
          setFailed(null);
        }}
        error={failed()}
      />
    </Dialog>
  );
}
