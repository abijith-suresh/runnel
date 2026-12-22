import { Button, Dialog, InlineError, SecretField, TextField, toast } from "@runnel/ui";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { AddDialog } from "./add-connection";
import { call, environments } from "./api";
import { createChange, forgetChecks, inspectConnectionString, nameProblem } from "./model";
import { route } from "./router";

type DialogState =
  | { kind: "add"; env?: string }
  | { kind: "rename" | "remove"; env: string; conn?: string }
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

export function Dialogs() {
  createEffect(route, close);
  onCleanup(close);
  return (
    <Show when={dialog()} keyed>
      {(d) => {
        if (d.kind === "add") return <AddDialog env={d.env} close={close} />;
        if (d.kind === "replace") return <ReplaceDialog env={d.env} conn={d.conn} />;
        if (d.kind === "rename") return <RenameDialog env={d.env} conn={d.conn} />;
        return <RemoveDialog env={d.env} conn={d.conn} />;
      }}
    </Show>
  );
}

function Cancel() {
  return (
    <Button variant="ghost" onClick={close}>
      Cancel
    </Button>
  );
}

function RenameDialog({ env, conn }: { env: string; conn?: string }) {
  const current = conn ?? env;
  const [name, setName] = createSignal(current);
  const [tried, setTried] = createSignal(false);
  const change = createChange();
  const problem = () => {
    const names = conn ? connections(env) : environments().map((e) => e.name);
    return nameProblem(
      name(),
      names.filter((taken) => taken !== current)
    );
  };
  const save = async () => {
    setTried(true);
    const next = name();
    if (problem()) return;
    if (next === current) return close();
    const done = await change.run((signal) =>
      conn
        ? call("connection rename", { env, connection: conn, name: next }, signal)
        : call("environment rename", { env, name: next }, signal)
    );
    if (!done) return;
    forgetChecks(env, conn);
    close();
  };
  return (
    <Dialog
      open
      onOpenChange={close}
      title={conn ? "Rename connection" : "Rename environment"}
      onSubmit={() => void save()}
      footer={
        <>
          <Cancel />
          <Button variant="primary" type="submit" disabled={change.busy()}>
            {change.busy() ? "Renaming…" : "Rename"}
          </Button>
        </>
      }
    >
      <TextField
        label="Name"
        mono
        value={name()}
        onChange={(next) => {
          setName(next);
          change.clear();
        }}
        error={change.failed()?.message ?? (tried() && problem())}
      />
    </Dialog>
  );
}

function RemoveDialog({ env, conn }: { env: string; conn?: string }) {
  const names = () => connections(env);
  const change = createChange();
  const remove = async () => {
    const done = await change.run((signal) =>
      conn
        ? call("connection remove", { env, connection: conn }, signal)
        : call("environment remove", { env }, signal)
    );
    if (!done) return;
    forgetChecks(env, conn);
    close();
  };
  const effect = () => {
    if (conn) return "Its saved connection string is removed too. The database doesn't change.";
    if (!names().length) return "It has no connections.";
    return (
      <>
        Its connections <span class="font-mono text-mono text-fg">{names().join(", ")}</span> and
        their saved connection strings are removed too. The databases don't change.
      </>
    );
  };
  return (
    <Dialog
      open
      onOpenChange={close}
      title={
        <>
          Remove <span class="font-mono">{conn ?? env}</span>?
        </>
      }
      footer={
        <>
          <Cancel />
          <Button variant="danger" disabled={change.busy()} onClick={() => void remove()}>
            {change.busy() ? "Removing…" : "Remove"}
          </Button>
        </>
      }
    >
      <p class="wrap-anywhere">{effect()}</p>
      <Show when={change.failed()}>
        {(failure) => <InlineError role="alert">{failure().message}</InlineError>}
      </Show>
    </Dialog>
  );
}

function ReplaceDialog({ env, conn }: { env: string; conn: string }) {
  const [uri, setUri] = createSignal("");
  const [tried, setTried] = createSignal(false);
  const change = createChange();
  const problem = () => inspectConnectionString(uri()).error;
  const save = async () => {
    setTried(true);
    if (problem()) return;
    const input = { env, connection: conn, uri: uri().trim() };
    if (!(await change.run((signal) => call("connection replace", input, signal)))) return;
    forgetChecks(env, conn);
    close();
    toast("Connection string replaced");
  };
  return (
    <Dialog
      open
      onOpenChange={close}
      title={
        <>
          Replace connection string for <span class="font-mono">{conn}</span>
        </>
      }
      onSubmit={() => void save()}
      class="max-w-lg"
      footer={
        <>
          <Cancel />
          <Button variant="primary" type="submit" disabled={change.busy()}>
            {change.busy() ? "Checking…" : "Replace"}
          </Button>
        </>
      }
    >
      <SecretField
        label="Connection string"
        readOnly={change.busy()}
        value={uri()}
        onChange={(next) => {
          setUri(next);
          change.clear();
        }}
        error={change.failed()?.message ?? (tried() && problem())}
      />
    </Dialog>
  );
}
