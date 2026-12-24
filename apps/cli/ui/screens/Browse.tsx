import {
  Button,
  cn,
  EmptyState,
  Icon,
  InlineError,
  ListIndicator,
  Page,
  PageHeader,
  Panel,
  Select,
  TextField,
} from "@runnel/ui";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { type Data, ERRORS, type Input, LIMITS, providerInfo } from "../../src/protocol.ts";
import { type Connection, call, environments } from "../api";
import { Documents } from "../documents";
import { check, checkFailure, createRead, enter, findConnection, userDatabases } from "../model";
import { go, href, type Place } from "../router";
import { AddButton } from "./Connections";

type Query = Input<"find"> & { limit: number; skip: number };
/** One page of documents, the query behind it and where the pages before it started. */
type Result = { query: Query; starts: number[]; found: Data<"find"> };
type Collection = Required<Place>;

// What is typed for a collection stays while the person looks at another screen, unless its
// connection was replaced by one to another host.
const blank = { filter: "", sort: "", limit: "20" };
const [draft, setDraft] = createSignal({ at: "", ...blank });

const objectProblem = (text: string) => {
  if (!text.trim()) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return null;
  } catch {}
  return "Enter a JSON object.";
};
const limitProblem = (text: string) => {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= LIMITS.documents ? null : `1 to ${LIMITS.documents}`;
};
const grouped = new Intl.NumberFormat();

/** Placeholder for documents on their way. Invisible for the first 200 ms, so fast loads skip it. */
function Loading() {
  return (
    <div aria-busy="true">
      <span class="sr-only" role="status">
        Loading
      </span>
      <div aria-hidden="true">
        <div class="flex h-11 items-center border-b border-line px-4">
          <span class="h-3 w-14 rn-skeleton" />
        </div>
        <For each={[0, 1, 2]}>
          {() => (
            <div class="flex flex-col gap-2 border-b border-line p-4 last:border-b-0">
              <span class="h-3 w-3 rn-skeleton" />
              <span class="ml-4 h-3 w-2/3 rn-skeleton" />
              <span class="ml-4 h-3 w-1/2 rn-skeleton" />
              <span class="h-3 w-3 rn-skeleton" />
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

const Hint = (props: { children: JSX.Element }) => (
  <p class={`px-4 py-10 text-center text-fg-muted ${enter(0)}`}>{props.children}</p>
);
const Failed = (props: { children: string }) => (
  <InlineError role="alert" class="p-4">
    {props.children}
  </InlineError>
);

/** Mounted once per collection, so its place never changes. */
function CollectionView({ place }: { place: Collection }) {
  const { env, conn: connection, db, collection } = place;
  const result = createRead<Result>();
  const total = createRead<number>();
  const [tried, setTried] = createSignal(false);
  const at = `${href.browse(place)} ${findConnection(env, connection)?.host}`;
  const text = () => (draft().at === at ? draft() : { at, ...blank });
  const edit = (part: Partial<typeof blank>) => setDraft({ ...text(), ...part });

  /** One page of a find; paging repeats the query that produced the page. */
  async function find(query: Query, starts: number[] = []) {
    await result.read(async (signal) => {
      const reply = await call("find", query, signal);
      if (!reply.ok) return reply;
      const { documents, truncated } = reply.data;
      // The last page says how many there are.
      if (!truncated && (documents.length || !query.skip)) total.set(query.skip + documents.length);
      return { ok: true, data: { query, starts, found: reply.data } };
    });
  }
  function run() {
    const { filter, sort, limit } = text();
    setTried(true);
    if (objectProblem(filter) || objectProblem(sort) || limitProblem(limit)) return;
    total.set();
    void find({
      env,
      connection,
      db,
      collection,
      format: "ejson",
      filter: filter.trim() || "{}",
      ...(sort.trim() ? { sort: sort.trim() } : {}),
      limit: Number(limit),
      skip: 0,
    });
  }
  const count = ({ filter }: Query) =>
    void total.read(async (signal) => {
      const input = { env, connection, db, collection, ...(filter ? { filter } : {}) };
      const reply = await call("count", input, signal);
      return reply.ok ? { ok: true, data: reply.data.count } : reply;
    });
  onSettled(run);

  return (
    <>
      <form
        class="flex flex-col gap-3 border-b border-line p-4"
        aria-label="Query"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <h2 class="truncate font-mono text-md text-fg" title={collection}>
          {collection}
        </h2>
        <div class="flex flex-wrap items-start gap-3 lg:flex-nowrap">
          <TextField
            class="min-w-0 basis-full lg:flex-2 lg:basis-0"
            label="Filter"
            mono
            value={text().filter}
            onChange={(filter) => edit({ filter })}
            error={tried() && objectProblem(text().filter)}
          />
          <TextField
            class="min-w-0 flex-1"
            label="Sort"
            mono
            value={text().sort}
            onChange={(sort) => edit({ sort })}
            error={tried() && objectProblem(text().sort)}
          />
          <TextField
            class="w-24"
            label="Limit"
            type="number"
            min={1}
            max={LIMITS.documents}
            mono
            value={text().limit}
            onChange={(limit) => edit({ limit })}
            error={tried() && limitProblem(text().limit)}
          />
          {/* As wide as its longest label and level with the fields, under their labels. */}
          <Button
            variant="primary"
            type="submit"
            class="min-w-20 max-sm:w-full sm:mt-5.5"
            disabled={result.busy()}
          >
            {result.busy() ? "Running…" : "Run"}
          </Button>
        </div>
      </form>
      <Show
        when={result.data()}
        fallback={
          <Show when={result.error()} fallback={result.busy() && <Loading />}>
            {(failure) => <Failed>{failure().message}</Failed>}
          </Show>
        }
      >
        {(page) => (
          <div
            class={cn(
              "transition-opacity duration-(--rn-duration-base)",
              result.busy() && "opacity-60 delay-200"
            )}
          >
            <Results
              result={page()}
              total={total}
              busy={result.busy()}
              onPage={(skip, starts) => void find({ ...page().query, skip }, starts)}
              onCount={() => count(page().query)}
            />
          </div>
        )}
      </Show>
    </>
  );
}

function Results(props: {
  result: Result;
  total: ReturnType<typeof createRead<number>>;
  busy: boolean;
  onPage: (skip: number, starts: number[]) => void;
  onCount: () => void;
}) {
  const documents = () => props.result.found.documents;
  const truncated = () => props.result.found.truncated;
  const skip = () => props.result.query.skip;
  // A single document over the size limit comes back as an empty page; step past it.
  const length = () => documents().length || (truncated() ? 1 : 0);
  const range = () => {
    const first = grouped.format(skip() + 1);
    const last = grouped.format(skip() + length());
    return first === last ? first : `${first}–${last}`;
  };
  const known = () => {
    const total = props.total.data();
    return total === undefined ? undefined : ` of ${grouped.format(total)}`;
  };
  return (
    <>
      <Show when={length() || skip()}>
        <div class="flex min-h-11 items-center justify-between gap-3 border-b border-line px-4 py-2">
          <div class="flex min-w-0 items-center gap-2">
            <Show when={length()}>
              <p aria-live="polite" class="whitespace-nowrap tabular-nums">
                {range()}
                {known()}
              </p>
              <Show when={!known()}>
                <Button
                  size="sm"
                  disabled={props.busy || props.total.busy()}
                  onClick={props.onCount}
                >
                  {props.total.busy() ? "Counting…" : "Count"}
                </Button>
              </Show>
              <Show when={props.total.error()}>
                {(failure) => <InlineError role="alert">{failure().message}</InlineError>}
              </Show>
            </Show>
          </div>
          <div class="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Previous page"
              disabled={props.busy || props.result.starts.length === 0}
              onClick={() => {
                const { starts } = props.result;
                props.onPage(starts.at(-1) ?? 0, starts.slice(0, -1));
              }}
            >
              <Icon name="chevron-right" size={14} class="rotate-180" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Next page"
              disabled={props.busy || !truncated()}
              onClick={() => props.onPage(skip() + length(), [...props.result.starts, skip()])}
            >
              <Icon name="chevron-right" size={14} />
            </Button>
          </div>
        </div>
      </Show>
      <Show
        when={documents().length > 0}
        fallback={
          <Hint>
            {truncated()
              ? "This document is too large to show."
              : props.result.query.filter !== "{}"
                ? "No documents match this filter."
                : skip()
                  ? "No more documents."
                  : "This collection is empty."}
          </Hint>
        }
      >
        <Documents documents={documents()} />
      </Show>
    </>
  );
}

/** Mounted once per database. */
function Database(props: { env: string; conn: string; db: string; collection?: string }) {
  const { env, conn, db } = props;
  const list = createRead<Data<"collections">>();
  onSettled(() => {
    void list.read((signal) => call("collections", { env, connection: conn, db }, signal));
  });
  const names = createMemo(
    () =>
      list
        .data()
        ?.collections.map((c) => c.name)
        .sort() ?? []
  );
  const missing = () => {
    const { collection } = props;
    const loaded = list.data();
    return loaded && !loaded.truncated && !!collection && !names().includes(collection);
  };
  return (
    <Panel class={enter(1)}>
      <Show
        when={!list.error()}
        fallback={<Failed>{list.error()?.message ?? ERRORS.InternalError}</Failed>}
      >
        <Show
          when={!list.data() || names().length > 0}
          fallback={<Hint>This database has no collections.</Hint>}
        >
          <div class="flex flex-col md:flex-row">
            {/* The divider sits on this wrapper so it runs the panel's full height. */}
            <div class="shrink-0 border-b border-line md:w-sidebar md:border-r md:border-b-0">
              <nav
                aria-label="Collections"
                class="max-h-64 overflow-y-auto py-1 md:max-h-[calc(100dvh-12rem)]"
              >
                <Show
                  when={list.data()}
                  fallback={
                    <div aria-hidden="true" class="flex flex-col gap-px px-1">
                      <For each={["w-3/4", "w-1/2", "w-2/3"]}>
                        {(width) => (
                          <div class="flex h-8 items-center px-3">
                            <span class={`h-3 rn-skeleton ${width}`} />
                          </div>
                        )}
                      </For>
                    </div>
                  }
                >
                  <ul class="relative flex flex-col gap-px px-1">
                    <ListIndicator
                      index={names().indexOf(props.collection ?? "")}
                      class="inset-x-1"
                    />
                    <For each={names()}>
                      {(name, i) => (
                        <li class={enter(i())}>
                          <a
                            href={href.browse({ env, conn, db, collection: name })}
                            aria-current={props.collection === name ? "page" : undefined}
                            title={name}
                            class="relative flex h-8 items-center rounded-md px-3 font-mono text-mono text-fg-muted transition-colors hover:bg-hover hover:text-fg aria-[current=page]:text-fg"
                          >
                            <span class="truncate">{name}</span>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </nav>
            </div>
            <div class="flex min-w-0 flex-1 flex-col">
              <Show when={!missing()} fallback={<Failed>{ERRORS.CollectionNotFound}</Failed>}>
                <Show
                  when={props.collection}
                  keyed
                  fallback={
                    <Show when={list.data()}>
                      <Hint>Choose a collection.</Hint>
                    </Show>
                  }
                >
                  {(collection) => <CollectionView place={{ env, conn, db, collection }} />}
                </Show>
              </Show>
            </div>
          </div>
        </Show>
      </Show>
    </Panel>
  );
}

/** The database type's name, when it has tables, which this screen can't show yet. */
function sqlName(connection?: Connection) {
  const info = providerInfo(connection?.provider ?? "");
  return info?.kind === "sql" ? info.name : undefined;
}

/** What to do or what went wrong while there is no database to show. */
function Choose(props: { place: Place }) {
  const connection = () => findConnection(props.place.env, props.place.conn);
  return (
    <Show when={props.place.conn} fallback={<Hint>Choose a connection.</Hint>}>
      <Show
        when={connection()}
        fallback={
          <Panel>
            <Failed>{ERRORS.ConnectionNotFound}</Failed>
          </Panel>
        }
      >
        {(found) => (
          <Show
            when={checkFailure(props.place.env ?? "", found())}
            fallback={
              <Show
                when={!sqlName(found())}
                fallback={
                  <Hint>
                    This screen can't show {sqlName(found())} tables yet. Use runnel query in a
                    terminal.
                  </Hint>
                }
              >
                <Show
                  when={found().databases}
                  fallback={<p class="px-4 py-10 text-center text-fg-muted rn-late">Checking…</p>}
                >
                  <Hint>
                    {userDatabases(found()).length > 0
                      ? "Choose a database."
                      : "This connection has no databases yet."}
                  </Hint>
                </Show>
              </Show>
            }
          >
            {(failure) => (
              <Panel>
                <Failed>{failure().message}</Failed>
              </Panel>
            )}
          </Show>
        )}
      </Show>
    </Show>
  );
}

const joined = ({ env, conn }: Place) => `${env}/${conn}`;

type Option = { value: string; label: string };
/** Keeps an open listbox stable when an overview refresh returns the same choices. */
const createOptions = (read: () => Option[]) =>
  createMemo((previous?: Option[]) => {
    const next = read();
    return previous?.length === next.length &&
      next.every(({ value }, i) => value === previous[i]?.value)
      ? previous
      : next;
  });

export function Browse(props: { place: Place }) {
  const options = createOptions(() =>
    environments().flatMap((env) =>
      env.connections.map((c) => ({
        value: joined({ env: env.name, conn: c.name }),
        label: `${env.name} / ${c.name}`,
      }))
    )
  );
  const target = createMemo(() => joined(props.place));
  const connection = () => findConnection(props.place.env, props.place.conn);
  // The stored databases show at once; this brings them up to date.
  createEffect(target, () => {
    const { env } = props.place;
    const found = connection();
    if (env && found) void check(env, found, "retry");
  });
  const databases = createOptions(() =>
    sqlName(connection())
      ? []
      : userDatabases(connection()).map((name) => ({ value: name, label: name }))
  );
  /** With one choice there is nothing to choose. */
  const only = createMemo(() => {
    const { env, conn, db } = props.place;
    const [option, ...others] = conn ? databases() : options();
    if (db || (env && !conn) || !option || others.length) return;
    return env && conn
      ? href.browse({ env, conn, db: option.value })
      : `${href.browse()}/${option.value}`;
  });
  createEffect(only, (address) => {
    if (address) go(address, true);
  });
  const database = createMemo(() => {
    const { env, conn, db } = props.place;
    const found = connection();
    // Another host means another database behind the same name: start over.
    return db && found && !sqlName(found)
      ? `${href.browse({ env, conn, db })} ${found.host}`
      : null;
  });
  return (
    <Page>
      <PageHeader title="Browse" />
      <Show
        when={options().length > 0}
        fallback={<EmptyState title="No connections" action={<AddButton />} />}
      >
        <div class={`flex flex-col gap-3 sm:flex-row ${enter(0)}`}>
          <Select
            class="min-w-0 sm:max-w-md sm:flex-2"
            aria-label="Connection"
            placeholder="Connection"
            mono
            options={options()}
            value={target()}
            onChange={(value) => value && go(`${href.browse()}/${value}`)}
          />
          <Select
            class="min-w-0 sm:max-w-xs sm:flex-1"
            aria-label="Database"
            placeholder="Database"
            mono
            disabled={databases().length === 0}
            options={databases()}
            value={props.place.db}
            onChange={(db) => db && go(href.browse({ ...props.place, db, collection: undefined }))}
          />
        </div>
        <Show when={database()} keyed fallback={<Choose place={props.place} />}>
          {(_) => (
            <Database
              env={props.place.env ?? ""}
              conn={props.place.conn ?? ""}
              db={props.place.db ?? ""}
              collection={props.place.collection}
            />
          )}
        </Show>
      </Show>
    </Page>
  );
}
