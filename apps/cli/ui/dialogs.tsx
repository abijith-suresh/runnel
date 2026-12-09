import { Button, Dialog, Icon, SecretField, TextField, toast } from "@runnel/ui";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { ApiError, data, operate } from "./api";
import { enter, inspectConnectionString, nameProblem } from "./model";
import { go, href, route } from "./router";

export type DialogState =
  | { kind: "rename-env"; env: string }
  | { kind: "remove-env"; env: string }
  | { kind: "rename-conn"; env: string; conn: string }
  | { kind: "remove-conn"; env: string; conn: string }
  | { kind: "replace"; env: string; conn: string };

export const [dialog, setDialog] = createSignal<DialogState | null>(null);
const close = () => setDialog(null);

/** The open dialog, or the one that just closed, so content stays put while it animates out. */
const shown = createMemo<DialogState | null>(
  (previous?: DialogState | null) => dialog() ?? previous ?? null
);
const isOpen = (...kinds: DialogState["kind"][]) => {
  const d = dialog();
  return d !== null && kinds.includes(d.kind);
};
const environment = (name: string) => data.config?.environments.find((e) => e.name === name);
const message = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : "The server could not complete this request.";

export function Dialogs() {
  return (
    <>
      <RenameDialog />
      <RemoveDialog />
      <ReplaceDialog />
    </>
  );
}

function RenameDialog() {
  const target = () => {
    const d = shown();
    if (d?.kind === "rename-env")
      return { d, name: d.env, taken: data.config?.environments.map((e) => e.name) ?? [] };
    if (d?.kind === "rename-conn")
      return {
        d,
        name: d.conn,
        taken: environment(d.env)?.connections.map((c) => c.name) ?? [],
      };
    return null;
  };
  const [name, setName] = createSignal("");
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  createEffect(
    () => dialog(),
    (d) => {
      if (d?.kind === "rename-env") setName(d.env);
      if (d?.kind === "rename-conn") setName(d.conn);
      setTried(false);
      setFailed(null);
    }
  );
  const problem = () => {
    const t = target();
    return t ? nameProblem(name(), t.taken, t.name) : null;
  };
  const save = async () => {
    setTried(true);
    const t = target();
    if (!t || problem() || busy()) return;
    const next = name();
    if (next === t.name) return close();
    setBusy(true);
    setFailed(null);
    try {
      if (t.d.kind === "rename-env") {
        await operate({ action: "renameEnvironment", env: t.d.env, name: next });
      } else if (t.d.kind === "rename-conn") {
        const { env, conn } = t.d;
        await operate({ action: "renameConnection", env, connection: conn, name: next });
        const r = route();
        if (r.name === "connection" && r.env === env && r.conn === conn) go(href.conn(env, next));
      }
      close();
      toast(`Renamed to ${next}`);
    } catch (cause) {
      setFailed(message(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={isOpen("rename-env", "rename-conn")}
      onOpenChange={(open) => !open && close()}
      title={shown()?.kind === "rename-env" ? "Rename environment" : "Rename connection"}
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

function RemoveDialog() {
  const info = () => {
    const d = shown();
    if (d?.kind === "remove-env")
      return {
        d,
        title: `Remove ${d.env}?`,
        names: environment(d.env)?.connections.map((c) => c.name) ?? [],
      };
    if (d?.kind === "remove-conn") return { d, title: `Remove ${d.env} / ${d.conn}?`, names: [] };
    return null;
  };
  const [busy, setBusy] = createSignal(false);
  // A refusal stays in the dialog, next to the button that caused it, rather than in a toast.
  const [failed, setFailed] = createSignal<string | null>(null);
  createEffect(
    () => dialog(),
    () => {
      setFailed(null);
    }
  );
  const remove = async () => {
    const i = info();
    if (!i || busy()) return;
    setBusy(true);
    setFailed(null);
    try {
      if (i.d.kind === "remove-env") {
        await operate({ action: "removeEnvironment", env: i.d.env });
        toast(`Removed ${i.d.env}`);
      } else if (i.d.kind === "remove-conn") {
        await operate({ action: "removeConnection", env: i.d.env, connection: i.d.conn });
        toast(`Removed ${i.d.conn}`);
      }
      close();
      go(href.overview());
    } catch (cause) {
      setFailed(message(cause));
    } finally {
      setBusy(false);
    }
  };
  const count = () => info()?.names.length ?? 0;
  return (
    <Dialog
      open={isOpen("remove-env", "remove-conn")}
      onOpenChange={(open) => !open && close()}
      title={<span class="font-mono text-[0.85rem]">{info()?.title}</span>}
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
      <Show
        when={info()?.d.kind === "remove-env"}
        fallback={<p>Its saved credential is deleted.</p>}
      >
        <Show when={count() > 0} fallback={<p>It has no connections.</p>}>
          <p>
            {count() === 1 ? "Its connection " : "Its connections "}
            <span class="font-mono text-fg">{info()?.names.join(", ")}</span>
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

function ReplaceDialog() {
  const target = () => {
    const d = shown();
    return d?.kind === "replace" ? d : null;
  };
  const [value, setValue] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [tried, setTried] = createSignal(false);
  const [failed, setFailed] = createSignal<string | null>(null);
  // The field is emptied whenever the dialog opens or closes; the string is never kept.
  createEffect(
    () => dialog(),
    () => {
      setValue("");
      setTried(false);
      setFailed(null);
    }
  );
  const problem = () => {
    const i = inspectConnectionString(value());
    if (!i) return "Paste a connection string.";
    return i.ok ? null : i.error;
  };
  // The new string is checked against the server first; a failure keeps the old credential.
  const save = async () => {
    setTried(true);
    const t = target();
    if (problem() || !t || busy()) return;
    const uri = value().trim();
    setFailed(null);
    setBusy(true);
    try {
      await operate({ action: "replaceCredential", env: t.env, connection: t.conn, uri });
      close();
      toast("Credential replaced");
    } catch (cause) {
      setFailed(message(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={isOpen("replace")}
      onOpenChange={(open) => !open && !busy() && close()}
      title={
        <>
          Replace credential · <span class="font-mono text-[0.85rem]">{target()?.conn}</span>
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
        label="Connection string"
        placeholder="mongodb+srv://…"
        value={value()}
        onChange={(next) => {
          setValue(next);
          setFailed(null);
        }}
        error={failed() ?? (tried() && problem())}
      />
    </Dialog>
  );
}
