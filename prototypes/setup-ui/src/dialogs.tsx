import { createEffect, createMemo, createSignal, Show } from "solid-js";
import {
  applyTest,
  fakeTest,
  inspectConnectionString,
  nameProblem,
  setState,
  state,
  type TestResult,
  updateConn,
} from "./data";
import { Button, Dialog, SecretField, TextField, toast } from "./kit";
import { go, href } from "./router";

export type DialogState =
  | { kind: "rename-env"; envId: string }
  | { kind: "remove-env"; envId: string }
  | { kind: "rename-conn"; envId: string; connId: string }
  | { kind: "remove-conn"; envId: string; connId: string }
  | { kind: "replace"; envId: string; connId: string };

export const [dialog, setDialog] = createSignal<DialogState | null>(null);
const close = () => setDialog(null);

/** The open dialog, or the one that just closed, so content stays put while it animates out. */
const shown = createMemo<DialogState | null>(
  (prev?: DialogState | null) => dialog() ?? prev ?? null
);

const envById = (id: string) => state.envs.find((e) => e.id === id);
const connById = (envId: string, id: string) =>
  envById(envId)?.connections.find((c) => c.id === id);

const isOpen = (...kinds: DialogState["kind"][]) => {
  const d = dialog();
  return d !== null && kinds.includes(d.kind);
};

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
    if (d?.kind === "rename-env") {
      const env = envById(d.envId);
      return { d, name: env?.name ?? "", taken: state.envs.map((e) => e.name) };
    }
    if (d?.kind === "rename-conn") {
      const env = envById(d.envId);
      return {
        d,
        name: connById(d.envId, d.connId)?.name ?? "",
        taken: env?.connections.map((c) => c.name) ?? [],
      };
    }
    return null;
  };
  const [name, setName] = createSignal("");
  const [tried, setTried] = createSignal(false);
  createEffect(
    () => dialog(),
    (d) => {
      if (d?.kind === "rename-env" || d?.kind === "rename-conn") {
        setName(target()?.name ?? "");
        setTried(false);
      }
    }
  );
  const problem = () => {
    const t = target();
    return t ? nameProblem(name(), t.taken, t.name) : null;
  };
  const save = () => {
    setTried(true);
    const t = target();
    if (!t || problem()) return;
    const next = name();
    if (t.d.kind === "rename-env") {
      const envId = t.d.envId;
      setState((s) => {
        const e = s.envs.find((x) => x.id === envId);
        if (e) e.name = next;
      });
    } else if (t.d.kind === "rename-conn") {
      const { envId, connId } = t.d;
      updateConn(connId, (c) => {
        c.name = next;
      });
      const env = envById(envId);
      if (env && location.hash.startsWith("#/c/")) go(href.conn(env.name, next));
    }
    close();
    toast(`Renamed to ${next}`);
  };
  return (
    <Dialog
      open={isOpen("rename-env", "rename-conn")}
      onOpenChange={(open) => !open && close()}
      title={shown()?.kind === "rename-env" ? "Rename environment" : "Rename connection"}
      onSubmit={save}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            Rename
          </Button>
        </>
      }
    >
      <TextField label="Name" mono value={name()} onChange={setName} error={tried() && problem()} />
    </Dialog>
  );
}

function RemoveDialog() {
  const info = () => {
    const d = shown();
    if (d?.kind === "remove-env") {
      const env = envById(d.envId);
      return { d, title: `Remove ${env?.name}?`, names: env?.connections.map((c) => c.name) ?? [] };
    }
    if (d?.kind === "remove-conn") {
      const env = envById(d.envId);
      const conn = connById(d.envId, d.connId);
      return { d, title: `Remove ${env?.name} / ${conn?.name}?`, names: [] as string[] };
    }
    return null;
  };
  const remove = () => {
    const i = info();
    if (!i) return;
    if (i.d.kind === "remove-env") {
      const envId = i.d.envId;
      const name = envById(envId)?.name;
      setState((s) => {
        s.envs = s.envs.filter((x) => x.id !== envId);
      });
      toast(`Removed ${name}`);
    } else if (i.d.kind === "remove-conn") {
      const { envId, connId } = i.d;
      const name = connById(envId, connId)?.name;
      setState((s) => {
        const e = s.envs.find((x) => x.id === envId);
        if (e) e.connections = e.connections.filter((x) => x.id !== connId);
      });
      toast(`Removed ${name}`);
    }
    close();
    go(href.overview());
  };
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
          <Button variant="danger" onClick={remove}>
            Remove
          </Button>
        </>
      }
    >
      <Show
        when={info()?.d.kind === "remove-env"}
        fallback={<p>Its saved credential is deleted.</p>}
      >
        <Show when={(info()?.names.length ?? 0) > 0} fallback={<p>It has no connections.</p>}>
          <p>
            {info()?.names.length === 1 ? "Its connection " : "Its connections "}
            <span class="font-mono text-fg">{info()?.names.join(", ")}</span>
            {info()?.names.length === 1 ? " and its credential are" : " and their credentials are"}{" "}
            deleted.
          </p>
        </Show>
      </Show>
    </Dialog>
  );
}

function ReplaceDialog() {
  const conn = () => {
    const d = shown();
    return d?.kind === "replace" ? { d, conn: connById(d.envId, d.connId) } : null;
  };
  const [value, setValue] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [tried, setTried] = createSignal(false);
  const [failed, setFailed] = createSignal<TestResult["error"] | null>(null);
  createEffect(
    () => dialog(),
    (d) => {
      if (d?.kind === "replace") {
        setValue("");
        setTried(false);
        setFailed(null);
      }
    }
  );
  const problem = () => {
    const i = inspectConnectionString(value());
    if (!i) return "Paste a connection string.";
    return i.ok ? null : i.error;
  };
  const error = () => {
    const f = failed();
    if (f) return `${f.code}: ${f.message}`;
    return tried() ? problem() : null;
  };

  // Test first; keep the old credential if the new one fails.
  const save = async () => {
    setTried(true);
    const c = conn();
    if (problem() || !c) return;
    setFailed(null);
    setBusy(true);
    const result = await fakeTest("ok");
    setBusy(false);
    if (!result.ok) return setFailed(result.error ?? null);
    updateConn(c.d.connId, (x) => {
      x.fake = "ok";
      applyTest(x, result);
    });
    close();
    toast("Credential replaced");
  };

  return (
    <Dialog
      open={isOpen("replace")}
      onOpenChange={(open) => !open && close()}
      title={
        <>
          Replace credential · <span class="font-mono text-[0.85rem]">{conn()?.conn?.name}</span>
        </>
      }
      onSubmit={save}
      class="max-w-lg"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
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
        onChange={setValue}
        error={error()}
      />
    </Dialog>
  );
}
