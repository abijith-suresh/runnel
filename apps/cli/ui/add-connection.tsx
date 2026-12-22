import { Button, Combobox, Dialog, SecretField, TextField } from "@runnel/ui";
import { createMemo, createSignal, onSettled, Show } from "solid-js";
import type { ErrorCode } from "../src/protocol.ts";
import { call, environments } from "./api";
import { createChange, freeName, inspectConnectionString, nameProblem } from "./model";

/** The connection string is fine to keep; only the database behind it did not answer well. */
const connectionFailures = new Set<ErrorCode | undefined>([
  "AuthenticationFailed",
  "DatabaseFailed",
  "DatabaseTimedOut",
  "DatabaseUnavailable",
  "PermissionDenied",
]);

export function AddDialog({ env: preferred, close }: { env?: string; close: () => void }) {
  const existing = environments().map((e) => e.name);
  const known = preferred ?? (existing.length === 1 ? existing[0] : undefined);
  const [env, setEnv] = createSignal(known ?? "");
  const [uri, setUri] = createSignal("");
  const [nameEdit, setNameEdit] = createSignal<string>();
  const [tried, setTried] = createSignal(false);
  const change = createChange();
  let fields: HTMLElement | undefined;

  let secret: HTMLInputElement | undefined;
  // Nobody should paste a connection string into an environment that is already filled in.
  onSettled(() => {
    if (known) secret?.focus();
  });

  const taken = () =>
    environments()
      .find((e) => e.name === env())
      ?.connections.map((c) => c.name) ?? [];
  const info = createMemo(() => inspectConnectionString(uri()));
  const name = () => {
    const { suggested } = info();
    return nameEdit() ?? (suggested ? freeName(suggested, taken()) : "");
  };
  const problems = createMemo(() => ({
    env: !existing.includes(env()) && nameProblem(env(), existing),
    uri: info().error,
    name: nameProblem(name(), taken()),
  }));
  const failed = (field: "uri" | "name") => {
    const failure = change.failed();
    return failure && (failure.code === "NameTaken") === (field === "name") && failure.message;
  };

  const focusProblem = () =>
    setTimeout(() => fields?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
  const save = async (offline = false) => {
    setTried(true);
    const { env: badEnv, uri: badUri, name: badName } = problems();
    if (badEnv || badUri || badName) return focusProblem();
    const input = { env: env(), connection: name(), uri: uri().trim() };
    const done = await change.run((signal) =>
      call("connection add", offline ? { ...input, offline } : input, signal)
    );
    if (done) close();
    else focusProblem();
  };

  return (
    <Dialog
      open
      onOpenChange={close}
      title="Add connection"
      class="max-w-lg"
      onSubmit={() => void save()}
      footer={
        <>
          <Show when={connectionFailures.has(change.failed()?.code)}>
            <Button class="mr-auto" onClick={() => void save(true)}>
              Add without checking
            </Button>
          </Show>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={change.busy()}>
            {change.busy() ? "Checking…" : "Add"}
          </Button>
        </>
      }
    >
      <div
        ref={(el) => {
          fields = el;
        }}
        class="flex flex-col gap-4"
      >
        <Show
          when={existing.length > 0}
          fallback={
            <TextField
              label="Environment"
              mono
              value={env()}
              onChange={setEnv}
              error={tried() && problems().env}
            />
          }
        >
          <Combobox
            label="Environment"
            newLabel="New environment"
            options={existing}
            value={env()}
            onChange={setEnv}
            error={tried() && problems().env}
          />
        </Show>
        <SecretField
          ref={(el) => {
            secret = el;
          }}
          label="Connection string"
          readOnly={change.busy()}
          value={uri()}
          onChange={(next) => {
            setUri(next);
            change.clear();
          }}
          // Something pasted that clearly isn't one is worth saying before Add.
          error={failed("uri") || ((tried() || uri().trim()) && problems().uri)}
        />
        <TextField
          label="Name"
          mono
          value={name()}
          onChange={setNameEdit}
          error={failed("name") || (tried() && problems().name)}
        />
      </div>
    </Dialog>
  );
}
