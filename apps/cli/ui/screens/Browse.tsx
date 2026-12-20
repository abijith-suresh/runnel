import {
  Button,
  ButtonLink,
  cn,
  EmptyState,
  Icon,
  ListIndicator,
  Page,
  PageHeader,
  Panel,
  SegmentedControl,
  Select,
  TextField,
} from "@runnel/ui";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  flush,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { type Data, type Failure, type Input, LIMITS, type Reply } from "../../src/protocol.ts";
import { call, environments } from "../api";
import { CopyButton } from "../copy";
import { enter, findConnection, key, runTest, settle, userDatabases } from "../model";
import { href } from "../router";

type FindQuery = Input<"find"> & { limit: number; skip: number };
type Result =
  | { kind: "find"; query: FindQuery; starts: number[]; value: Data<"find"> }
  | { kind: "count"; count: number };

// Kept for the session, so leaving the screen and coming back keeps the place.
const [target, setTarget] = createSignal<string | null>(null);
const [db, setDb] = createSignal<string | null>(null);
const [collections, setCollections] = createSignal<string[] | null>(null);
const [collection, setCollection] = createSignal<string | null>(null);
const [mode, setMode] = createSignal<"find" | "count">("find");
const [filter, setFilter] = createSignal("");
const [sort, setSort] = createSignal("");
const [limit, setLimit] = createSignal("20");
const [result, setResult] = createSignal<Result | null>(null);
const [error, setError] = createSignal<Failure | null>(null);
const [pending, setPending] = createSignal<AbortController>();
const busy = () => !!pending();

const split = (value: string | null) => {
  const [env, connection] = value?.split("\u0000") ?? [];
  return env && connection ? { env, connection } : null;
};

function cancel() {
  pending()?.abort();
  setPending(undefined);
  setResult(null);
}

async function load<T>(
  work: (signal: AbortSignal) => Promise<Reply<T>>,
  apply: (value: T) => void
) {
  pending()?.abort();
  const controller = new AbortController();
  const { signal } = controller;
  setPending(controller);
  const started = performance.now();
  setError(null);
  const reply = await work(signal);
  if (!result()) await settle(started);
  if (signal.aborted) return;
  setPending(undefined);
  if (reply.ok) apply(reply.data);
  else {
    setResult(null);
    setError(reply.error);
  }
}

export function clearBrowse(env?: string, connection?: string) {
  const selected = split(target());
  if (env && (selected?.env !== env || (connection && selected.connection !== connection))) return;
  chooseConnection(null);
  setFilter("");
  setSort("");
  setLimit("20");
}

function chooseConnection(value: string | null) {
  setTarget(value);
  chooseDatabase(null);
  const t = split(value);
  if (!t) return;
  void load(
    (signal) => runTest(t, signal),
    ({ databases }) => {
      const names = userDatabases(databases);
      if (names.length === 1) chooseDatabase(names[0] ?? null);
    }
  );
}

function chooseDatabase(value: string | null) {
  cancel();
  setDb(value);
  setCollections(null);
  setCollection(null);
  setError(null);
  if (!value) return;
  const t = split(target());
  if (!t) return;
  void load(
    (signal) => call("list", { ...t, db: value }, signal),
    (value) => setCollections(value.collections.map((c) => c.name).sort())
  );
}

function chooseCollection(name: string) {
  if (collection() !== name || mode() !== "find") setResult(null);
  setCollection(name);
  setFilter("");
  setSort("");
  setMode("find");
  // Writes are batched; commit them so the query reads the new collection.
  flush();
  run();
}

const objectProblem = (text: string) => {
  if (!text.trim()) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return null;
  } catch {}
  return "Enter a JSON object.";
};
const limitProblem = () => {
  const n = Number(limit());
  return Number.isInteger(n) && n >= 1 && n <= LIMITS.documents ? null : `1 to ${LIMITS.documents}`;
};

/** One page of a find; paging repeats the query that produced the page. */
function find(query: FindQuery, starts: number[] = []) {
  void load(
    (signal) => call("find", query, signal),
    (value) => setResult({ kind: "find", query, starts, value })
  );
}

function run() {
  const t = split(target());
  const database = db();
  const name = collection();
  if (!t || !database || !name) return;
  if (objectProblem(filter()) || (mode() === "find" && (objectProblem(sort()) || limitProblem())))
    return cancel();
  const base = { ...t, db: database, collection: name, filter: filter().trim() || "{}" };
  if (mode() === "count") {
    void load(
      (signal) => call("count", base, signal),
      (value) => setResult({ kind: "count", count: value.count })
    );
    return;
  }
  const order = sort().trim();
  find({
    format: "ejson",
    ...base,
    ...(order ? { sort: order } : {}),
    limit: Number(limit()),
    skip: 0,
  });
}

const grouped = new Intl.NumberFormat();

/** A type wrapper such as { "$oid": "…" } around a single value. */
const wrapper = (value: unknown): boolean => {
  if (value === null || typeof value !== "object") return true;
  if (Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0]?.startsWith("$") === true &&
    wrapper((value as Record<string, unknown>)[keys[0]])
  );
};

/**
 * A display token. The kinds colour keys, $-prefixed type keys ({ "$oid": … }), strings,
 * numbers and literals; "plain" is punctuation and whitespace. The tokens joined are the text
 * that is shown and copied.
 */
type Kind = "key" | "type" | "string" | "number" | "literal" | "plain";
type Token = [kind: Kind, text: string];

const scalar = (value: unknown): Token => [
  typeof value === "string" ? "string" : typeof value === "number" ? "number" : "literal",
  JSON.stringify(value),
];
const label = (name: string): Token => [
  name.startsWith("$") ? "type" : "key",
  JSON.stringify(name),
];

const inline = (value: unknown, out: Token[]) => {
  if (value === null || typeof value !== "object") {
    out.push(scalar(value));
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    out.push(["plain", "{ "], label(k), ["plain", ": "]);
    inline(v, out);
    out.push(["plain", " }"]);
  }
};

const safe = (text: string) => {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
};

/**
 * Canonical to relaxed EJSON for display: numbers become plain numbers and dates ISO strings,
 * except where that would lose a value (an Int64 beyond 2^53, a non-finite double, -0).
 */
function relaxed(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(relaxed);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const only = keys.length === 1 ? keys[0] : undefined;
  const text = only ? record[only] : undefined;
  if (typeof text === "string") {
    if (only === "$numberInt") return Number(text);
    if (only === "$numberLong") return safe(text) ?? value;
    if (only === "$numberDouble") {
      const n = Number(text);
      return Number.isFinite(n) && !Object.is(n, -0) ? n : value;
    }
  }
  if (only === "$date" && text !== null && typeof text === "object") {
    const ms = safe(String((text as { $numberLong?: unknown }).$numberLong));
    if (ms !== null && ms >= 0 && ms < 253402300800000)
      return { $date: new Date(ms).toISOString().replace(".000Z", "Z") };
  }
  return Object.fromEntries(keys.map((k) => [k, relaxed(record[k])]));
}

/** Indented EJSON, with type wrappers kept on their value's line. */
function ejson(value: unknown, out: Token[] = [], depth = 0): Token[] {
  if (wrapper(value)) {
    inline(value, out);
    return out;
  }
  const pad = "  ".repeat(depth + 1);
  const end = "  ".repeat(depth);
  const array = Array.isArray(value);
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    out.push(["plain", array ? "[]" : "{}"]);
    return out;
  }
  out.push(["plain", array ? "[\n" : "{\n"]);
  entries.forEach(([k, v], i) => {
    out.push(["plain", i === 0 ? pad : `,\n${pad}`]);
    if (!array) out.push(label(k), ["plain", ": "]);
    ejson(v, out, depth + 1);
  });
  out.push(["plain", `\n${end}${array ? "]" : "}"}`]);
  return out;
}

const tone: Record<Kind, string | undefined> = {
  key: "text-code-key",
  type: "text-code-type",
  string: "text-code-string",
  number: "text-code-number",
  literal: "text-code-number",
  plain: undefined,
};
/** Past this many tokens a document shows as plain text, so a huge page stays light. */
const highlightLimit = 10_000;

/** The tokens as text nodes, coloured by kind; never parsed as markup. */
function Highlighted(props: { tokens: Token[] }) {
  return (
    <Show
      when={props.tokens.length <= highlightLimit}
      fallback={<span class="text-fg">{props.tokens.map((t) => t[1]).join("")}</span>}
    >
      {props.tokens.map(([kind, text]) =>
        kind === "plain" ? text : <span class={tone[kind]}>{text}</span>
      )}
    </Show>
  );
}

function Documents(props: { result: Extract<Result, { kind: "find" }> }) {
  const documents = () => props.result.value.documents;
  const skip = () => props.result.query.skip;
  const size = () => props.result.query.limit;
  const first = () => skip() + 1;
  const last = () => skip() + documents().length;
  // A single document over the byte budget comes back as an empty page; step past it.
  const next = () => skip() + Math.max(1, documents().length);
  const truncation = () => {
    const { truncated } = props.result.value;
    if (!truncated) return null;
    return truncated === "bytes"
      ? `Truncated at ${LIMITS.resultBytes / 1024} KiB`
      : `Truncated at ${grouped.format(size())} documents`;
  };
  return (
    <div class="flex flex-col">
      <div class="flex min-h-11 items-center justify-between gap-3 border-b border-line px-4 py-2">
        <p class="flex min-w-0 items-center gap-3 text-sm text-fg-muted" aria-live="polite">
          <span class="font-mono tabular-nums text-fg">
            {documents().length === 0
              ? "0"
              : `${grouped.format(first())}–${grouped.format(last())}`}
          </span>
          <Show when={truncation()}>
            {(text) => <span class="truncate text-warning">{text()}</span>}
          </Show>
        </p>
        <div class="flex items-center gap-1">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Previous page"
            disabled={busy() || props.result.starts.length === 0}
            onClick={() => {
              const starts = props.result.starts;
              find({ ...props.result.query, skip: starts.at(-1) ?? 0 }, starts.slice(0, -1));
            }}
          >
            <Icon name="chevron-right" size={14} class="rotate-180" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Next page"
            disabled={busy() || !props.result.value.truncated}
            onClick={() =>
              find({ ...props.result.query, skip: next() }, [...props.result.starts, skip()])
            }
          >
            <Icon name="chevron-right" size={14} />
          </Button>
        </div>
      </div>
      <Show
        when={documents().length > 0}
        fallback={
          <p class={`px-4 py-10 text-center text-fg-muted ${enter(0)}`}>
            {props.result.value.truncated
              ? "This document is over the page budget. Step past it with Next."
              : props.result.query.filter !== "{}"
                ? "No documents match this filter"
                : skip() > 0
                  ? "No more documents"
                  : "This collection is empty"}
          </p>
        }
      >
        <ol aria-label="Documents" class="flex flex-col">
          <For each={documents()}>
            {(document, i) => {
              const tokens = ejson(relaxed(document));
              const text = tokens.map((t) => t[1]).join("");
              return (
                <li class={`group relative border-b border-line last:border-b-0 ${enter(i())}`}>
                  <pre class="overflow-x-auto py-3 pr-12 pl-4 font-mono text-[0.8rem] leading-5 text-fg-muted max-md:wrap-anywhere max-md:whitespace-pre-wrap">
                    <Highlighted tokens={tokens} />
                  </pre>
                  <CopyButton
                    text={() => text}
                    label="Copy document"
                    class="absolute top-2 right-2 bg-surface opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                  />
                </li>
              );
            }}
          </For>
        </ol>
      </Show>
    </div>
  );
}

const found = () => {
  const r = result();
  return r?.kind === "find" ? r : false;
};
const counted = () => {
  const r = result();
  return r?.kind === "count" ? r : false;
};

/** Placeholder for a result on its way. Invisible for the first 200 ms, so fast loads skip it. */
function Loading() {
  return (
    <div aria-busy="true">
      <span class="sr-only" role="status">
        Loading
      </span>
      <Show
        when={mode() === "find"}
        fallback={
          <div aria-hidden="true" class="flex flex-col gap-2 px-4 py-6">
            <span class="rn-skeleton h-3.5 w-36" />
            <span class="rn-skeleton h-7 w-20" />
          </div>
        }
      >
        <div aria-hidden="true">
          <div class="flex min-h-11 items-center border-b border-line px-4">
            <span class="rn-skeleton h-3.5 w-14" />
          </div>
          <For each={[0, 1, 2]}>
            {() => (
              <div class="flex flex-col gap-2 border-b border-line px-4 py-4 last:border-b-0">
                <span class="rn-skeleton h-3 w-3" />
                <span class="rn-skeleton ml-4 h-3 w-2/3" />
                <span class="rn-skeleton ml-4 h-3 w-1/3" />
                <span class="rn-skeleton ml-4 h-3 w-1/2" />
                <span class="rn-skeleton h-3 w-3" />
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function Results() {
  return (
    <Show
      when={error()}
      fallback={
        <Switch>
          <Match when={found()}>{(r) => <Documents result={r()} />}</Match>
          <Match when={counted()}>
            {(r) => (
              <div class={`flex flex-col gap-1 px-4 py-6 ${enter(0)}`} aria-live="polite">
                <span class="text-sm text-fg-muted">Matching documents</span>
                <span class="font-mono text-2xl tabular-nums text-fg">
                  {grouped.format(r().count)}
                </span>
              </div>
            )}
          </Match>
          <Match when={busy() && collection()}>
            <Loading />
          </Match>
        </Switch>
      }
    >
      {(e) => (
        <p
          class={`flex items-start gap-2 px-4 py-4 text-sm text-fg-muted ${enter(0)}`}
          role="alert"
        >
          <Icon name="alert" size={14} class="mt-0.5 text-danger" />
          <span>
            <span class="font-mono text-danger">{e().code}</span> {e().message}
          </span>
        </p>
      )}
    </Show>
  );
}

function Query() {
  const [tried, setTried] = createSignal(false);
  return (
    <form
      class="flex flex-col gap-3 border-b border-line p-4"
      aria-label="Query"
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        run();
      }}
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="min-w-0 truncate font-mono text-md text-fg">{collection()}</h2>
        <SegmentedControl
          aria-label="Operation"
          value={mode()}
          onChange={(value) => {
            setMode(value === "count" ? "count" : "find");
            setResult(null);
            setError(null);
            // Switching answers straight away with the same filter; Run is for edits.
            flush();
            run();
          }}
          options={[
            { value: "find", label: "Find" },
            { value: "count", label: "Count" },
          ]}
        />
      </div>
      <div class="flex flex-col gap-3 lg:flex-row lg:items-start">
        <TextField
          class="min-w-0 flex-[2]"
          aria-label="Filter"
          placeholder='{ "status": "active" }'
          mono
          value={filter()}
          onChange={setFilter}
          error={tried() && objectProblem(filter())}
        />
        <Show when={mode() === "find"}>
          <TextField
            class={`min-w-0 flex-1 ${enter(0)}`}
            aria-label="Sort"
            placeholder='{ "_id": -1 }'
            mono
            value={sort()}
            onChange={setSort}
            error={tried() && objectProblem(sort())}
          />
          <TextField
            class={`w-full lg:w-24 ${enter(1)}`}
            aria-label="Limit"
            type="number"
            min={1}
            max={LIMITS.documents}
            mono
            value={limit()}
            onChange={setLimit}
            error={tried() && limitProblem()}
          />
        </Show>
        <Button variant="primary" type="submit" disabled={busy()}>
          {busy() ? "Running…" : "Run"}
        </Button>
      </div>
    </form>
  );
}

export function Browse() {
  const options = createMemo(() =>
    environments().flatMap((env) =>
      env.connections.map((c) => ({
        value: key(env.name, c.name),
        label: `${env.name} / ${c.name}`,
      }))
    )
  );
  onCleanup(() => {
    if (!pending()) return;
    if (!collections()) chooseConnection(null);
    else cancel();
  });
  createEffect(options, (current) => {
    if (current.some((o) => o.value === target())) return;
    chooseConnection(current.length === 1 ? (current[0]?.value ?? null) : null);
  });
  // Keep an open listbox stable when an overview refresh returns the same names.
  const databases = createMemo((previous?: { value: string; label: string }[]) => {
    const t = split(target());
    const names = t ? userDatabases(findConnection(t.env, t.connection)?.knownDatabases ?? []) : [];
    if (previous?.length === names.length && names.every((name, i) => name === previous[i]?.value))
      return previous;
    return names.map((name) => ({ value: name, label: name }));
  });
  return (
    <Page>
      <PageHeader title="Browse" />
      <Show
        when={options().length > 0}
        fallback={
          <EmptyState
            title="No connections"
            action={
              <ButtonLink variant="primary" href={href.add()}>
                <Icon name="plus" size={14} />
                Add connection
              </ButtonLink>
            }
          />
        }
      >
        <div class={`flex flex-col gap-3 sm:flex-row ${enter(0)}`}>
          <Select
            class="sm:w-72"
            aria-label="Connection"
            placeholder="Connection"
            mono
            options={options()}
            value={target()}
            onChange={chooseConnection}
          />
          <Select
            class="sm:w-56"
            aria-label="Database"
            placeholder="Database"
            mono
            disabled={!target()}
            options={databases()}
            value={db()}
            onChange={chooseDatabase}
          />
        </div>
        <Show
          when={target() && db()}
          fallback={
            <Show
              when={error()}
              fallback={
                <p class={`py-6 text-center text-fg-muted ${enter(1)}`}>
                  {target()
                    ? "Choose a database to see its collections."
                    : "Choose a connection, then a database."}
                </p>
              }
            >
              <Panel>
                <Results />
              </Panel>
            </Show>
          }
        >
          <Panel class={`grid md:grid-cols-[14rem_minmax(0,1fr)] ${enter(1)}`}>
            {/* The divider sits on this wrapper so it runs the panel's full height. */}
            <div class="border-b border-line md:border-r md:border-b-0">
              <nav
                aria-label="Collections"
                class="max-h-64 overflow-y-auto py-1 md:max-h-[calc(100dvh-12rem)]"
              >
                <Show
                  when={(collections() ?? []).length > 0}
                  fallback={
                    <Show
                      when={collections() !== null}
                      fallback={
                        <Show when={busy()}>
                          <div aria-hidden="true" class="flex flex-col gap-px px-1">
                            <For each={[0.7, 0.5, 0.6]}>
                              {(width) => (
                                <div class="flex h-8 items-center px-3">
                                  <span
                                    class="rn-skeleton h-3"
                                    style={{ width: `${width * 100}%` }}
                                  />
                                </div>
                              )}
                            </For>
                          </div>
                        </Show>
                      }
                    >
                      <p class={`px-4 py-3 text-sm text-fg-subtle ${enter(0)}`}>
                        No collections in this database
                      </p>
                    </Show>
                  }
                >
                  <ul class="relative flex flex-col gap-px px-1">
                    <ListIndicator
                      index={(collections() ?? []).indexOf(collection() ?? "")}
                      class="inset-x-1"
                    />
                    <For each={collections() ?? []}>
                      {(name, i) => (
                        <li class={enter(i())}>
                          <button
                            type="button"
                            aria-current={collection() === name ? "true" : undefined}
                            class="relative flex h-8 w-full cursor-pointer items-center rounded-md px-3 text-left font-mono text-[0.8rem] text-fg-muted transition-colors hover:bg-hover hover:text-fg aria-[current=true]:text-fg"
                            onClick={() => chooseCollection(name)}
                          >
                            <span class="truncate">{name}</span>
                          </button>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </nav>
            </div>
            <div
              class={cn(
                "flex min-w-0 flex-col transition-opacity duration-(--rn-duration-base)",
                busy() && result() && "opacity-60 delay-200"
              )}
            >
              <Show
                when={collection()}
                fallback={
                  <>
                    <Results />
                    <Show when={!error()}>
                      <p class="px-4 py-10 text-center text-fg-muted">
                        Choose a collection to read its documents.
                      </p>
                    </Show>
                  </>
                }
              >
                <Query />
                <Results />
              </Show>
            </div>
          </Panel>
        </Show>
      </Show>
    </Page>
  );
}
