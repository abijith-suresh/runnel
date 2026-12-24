import { isAbsolute } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as S from "effect/Schema";
import {
  type ConnectionName,
  type Data,
  type Described,
  type Failure,
  type Format,
  type Input,
  type Json,
  LIMITS,
  type Databases as Names,
  type OperationName,
  type ProviderInfo,
  providerInfo,
  RunnelError,
  type Settings,
  type Target,
} from "../protocol.ts";
import { unsupported } from "../providers/index.ts";
import type { DocumentClient, SqlClient } from "../providers/provider.ts";
import { version } from "../shared/runtime.ts";
import {
  asRunnelError,
  type Catalog,
  type Connection,
  database,
  entry,
  environment,
  get,
  makeEditor,
  name,
  notConnectionString,
  readCatalog,
  rename,
} from "./catalog.ts";
import { readCredential } from "./credentials.ts";
import type { Databases } from "./databases.ts";
import type { history } from "./history.ts";
import type { Scripts, ScriptTarget } from "./scripts.ts";
import { fields, integer } from "./settings.ts";
import { chooseConnection, chooseDatabase, storedDatabase } from "./targets.ts";

function exactNumbers(value: Json): boolean {
  if (typeof value === "number")
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  return !value || typeof value !== "object" || Object.values(value).every(exactNumbers);
}

const empty = S.Record(S.String, S.Never);
const pair = { env: name, connection: name };
const uri = S.String.check(
  S.isNonEmpty(),
  S.makeFilter((s) => Buffer.byteLength(s) <= LIMITS.uriBytes)
);
const some = { env: S.optionalKey(name), connection: S.optionalKey(name) };
const target = { ...some, db: S.optionalKey(database) };
/** A script names its own targets, so they get the same check as the command's. */
const decodeTarget = (input: unknown) =>
  S.decodeUnknownEffect(S.Struct(target))(input).pipe(
    Effect.mapError(() => new RunnelError("InputInvalid"))
  );
/** Of a collection or a table. */
const source = S.String.check(S.isPattern(/^[^\0]{1,1024}$/), notConnectionString);
const format = S.optionalKey(S.Literals(["ejson", "json"]));
/** SQL results have only one format. */
const documentFormat = (format: Format | undefined) => (provider: ProviderInfo) => {
  if (format && provider.kind === "sql")
    throw new RunnelError(
      "InputInvalid",
      `--format is for document databases. Leave it out for ${provider.name}.`
    );
};
const limit = S.optionalKey(integer([1, LIMITS.documents]));
const text = S.optionalKey(S.String);
const data = <T>(data: T) => ({ data });
const attempt = <T>(run: () => T) => Effect.try({ try: run, catch: asRunnelError });

type Operation<K extends OperationName> = {
  input: S.Codec<Input<K>>;
  browser: boolean;
  run: (
    input: Input<K>,
    terminal: boolean
  ) => Effect.Effect<{ data: Data<K>; warning?: Failure }, RunnelError>;
};
type Control = {
  status: () => Data<"server status">;
  stop: () => Promise<void>;
  busy: () => boolean;
  cancel: Effect.Effect<never, RunnelError>;
  link: () => Promise<string>;
  configure: (settings: Settings) => void;
};

const stored = ({ knownDatabases, refreshedAt }: Connection) =>
  refreshedAt || knownDatabases.length ? knownDatabases : null;
function list<T extends object>(catalog: Catalog, extra: (connection: Connection) => T) {
  return Object.keys(catalog.environments)
    .sort()
    .map((env) => {
      const { connections } = environment(catalog, env);
      return {
        name: env,
        connections: Object.keys(connections)
          .sort()
          .map((name) => {
            const item = entry(catalog, { env, connection: name });
            return { name, provider: item.provider, databases: stored(item), ...extra(item) };
          }),
      };
    });
}
/** Null, when the database user may not list databases, forgets what an earlier one could see. */
function seen(names: Names | null) {
  return {
    knownDatabases: names?.databases.filter(S.is(database)) ?? [],
    refreshedAt: names && new Date().toISOString(),
  };
}

export function makeOperations(
  db: Databases,
  scripts: Scripts,
  log: ReturnType<typeof history>,
  control: Control
) {
  const edit = makeEditor(db.forget);
  // Shutdown interrupts database work, never the reply from a completed catalog commit.
  const interruptOnStop = Effect.raceFirst(control.cancel);
  const lookup = (input: ConnectionName) =>
    Effect.flatMap(readCatalog, (catalog) => attempt(() => entry(catalog, input)));
  /** Asks a connection for its databases and stores the answer. */
  function load(input: ConnectionName, current: Connection) {
    return Effect.gen(function* () {
      const { names, host } = yield* Effect.gen(function* () {
        const names = yield* db.use(current, (client, signal) => client.databases(signal));
        if (current.host) return { names, host: current.host };
        // Catalogs from before 1.0 have no host yet.
        const uri = yield* Effect.tryPromise({
          try: () => readCredential(current.secretRef),
          catch: asRunnelError,
        });
        return { names, host: (yield* db.identify(uri)).host };
      }).pipe(interruptOnStop);
      return yield* edit((catalog) => {
        const found = seen(names);
        Object.assign(entry(catalog, input, current), { host, ...found });
        return data({ databases: found.knownDatabases, truncated: names.truncated });
      });
    });
  }
  /** `catalog` belongs to the caller, so what is learned here also serves its later lookups. */
  function resolve(
    catalog: Catalog,
    input: Target,
    named?: (names: ConnectionName) => void,
    accept?: (provider: ProviderInfo) => void
  ): Effect.Effect<ScriptTarget, RunnelError> {
    return Effect.gen(function* () {
      const { env, connection, item } = yield* attempt(() => chooseConnection(catalog, input));
      named?.({ env, connection });
      // Say what no choice of database would change before asking for one.
      yield* attempt(() => {
        const info = providerInfo(item.provider);
        if (!info) throw new RunnelError("ProviderUnsupported");
        accept?.(info);
      });
      let db = yield* attempt(() => storedDatabase(item, input.db));
      if (db === undefined) {
        const names = yield* load({ env, connection }, item).pipe(
          Effect.map((reply) => reply.data),
          Effect.catchIf(
            (error) => error.code === "PermissionDenied",
            () => Effect.succeed(null)
          )
        );
        if (names) Object.assign(item, seen(names));
        db = yield* attempt(() => chooseDatabase(item.provider, names, input.db));
      }
      return { env, connection, db, provider: item.provider, secretRef: item.secretRef };
    });
  }

  /** Runs a database operation and, for the terminal, records its names and outcome. */
  function record<T>(
    operation: OperationName,
    terminal: boolean,
    run: (catalog: Catalog, named: (names: ConnectionName) => void) => Effect.Effect<T, RunnelError>
  ) {
    return Effect.gen(function* () {
      const catalog = yield* readCatalog;
      const { historyEnabled, historyLimit } = catalog.settings;
      const start = Date.now();
      let names: Partial<ConnectionName> = {};
      const work = run(catalog, (chosen) => {
        names = chosen;
      });
      if (!terminal || !historyEnabled) return yield* work;
      return yield* work.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
            log.append(
              {
                operation,
                ...names,
                timestamp: new Date(start).toISOString(),
                durationMs: Math.max(0, Date.now() - start),
                ...(Exit.isFailure(exit)
                  ? {
                      error:
                        error instanceof RunnelError
                          ? error.code
                          : Cause.hasInterrupts(exit.cause)
                            ? "Cancelled"
                            : "InternalError",
                    }
                  : {}),
              },
              historyLimit
            );
          })
        )
      );
    });
  }
  function query<T>(
    operation: OperationName,
    terminal: boolean,
    input: Target,
    run: (target: ScriptTarget, catalog: Catalog) => Effect.Effect<T, RunnelError>,
    accept?: (provider: ProviderInfo) => void
  ) {
    return record(operation, terminal, (catalog, named) =>
      Effect.gen(function* () {
        const target = yield* resolve(catalog, input, named, accept);
        const { env, connection, db } = target;
        const result = yield* run(target, catalog).pipe(interruptOnStop);
        return data({ env, connection, db, ...result });
      })
    );
  }
  /** A command that only one kind of provider has. The kind promises what its client can do. */
  function only<Client extends DocumentClient | SqlClient>(kind: ProviderInfo["kind"]) {
    return <T>(
      operation: OperationName,
      terminal: boolean,
      input: Target,
      run: (client: Client, db: string, signal: AbortSignal) => Promise<T>
    ) =>
      query(
        operation,
        terminal,
        input,
        (t) => db.use(t, (client, signal) => run(client as Client, t.db, signal)),
        (provider) => {
          if (provider.kind !== kind) throw unsupported(provider, operation);
        }
      );
  }
  const documents = only<DocumentClient>("document");
  const tables = only<SqlClient>("sql");

  const operations: { [K in OperationName]: Operation<K> } = {
    "connection list": {
      input: empty,
      browser: false,
      run: () => Effect.map(readCatalog, (c) => data({ environments: list(c, () => ({})) })),
    },
    overview: {
      input: empty,
      browser: true,
      run: () =>
        Effect.map(readCatalog, (c) =>
          data({
            version,
            settings: c.settings,
            environments: list(c, ({ host = null }) => ({ host })),
          })
        ),
    },
    "connection add": {
      input: S.Struct({ ...pair, uri, offline: S.optionalKey(S.Boolean) }),
      browser: true,
      run: ({ env, connection, uri, offline }) =>
        Effect.gen(function* () {
          const free = (catalog: Catalog) => {
            const group = get(catalog.environments, env) ?? { connections: {} };
            if (get(group.connections, connection)) throw new RunnelError("NameTaken");
            return group;
          };
          const catalog = yield* readCatalog;
          yield* attempt(() => free(catalog));
          const { provider, host, databases } = offline
            ? { ...(yield* db.identify(uri)), databases: null }
            : yield* db.check(uri).pipe(interruptOnStop);
          return yield* edit(async (catalog, store) => {
            const group = free(catalog);
            const item = { provider, host, secretRef: await store(uri), ...seen(databases) };
            catalog.environments[env] = group;
            group.connections[connection] = item;
            return data({ env, connection, provider, databases: stored(item) });
          });
        }),
    },
    "connection replace": {
      input: S.Struct({ ...pair, uri }),
      browser: true,
      run: ({ env, connection, uri }) =>
        Effect.gen(function* () {
          const input = { env, connection };
          const expected = yield* lookup(input);
          const { provider, host, databases } = yield* db.check(uri).pipe(interruptOnStop);
          return yield* edit(async (catalog, store) => {
            const current = entry(catalog, input, expected);
            const secretRef = await store(uri);
            Object.assign(current, { provider, host, ...seen(databases), secretRef });
            return { data: input, obsolete: [expected] };
          });
        }),
    },
    "connection rename": {
      input: S.Struct({ ...pair, name }),
      browser: true,
      run: (input) =>
        edit((catalog) => {
          const { env, connection, name } = input;
          rename(environment(catalog, env).connections, connection, name, entry(catalog, input));
          return data({ env, connection: name });
        }),
    },
    "connection remove": {
      input: S.Struct(pair),
      browser: true,
      run: (input) =>
        edit((catalog) => {
          const current = entry(catalog, input);
          delete environment(catalog, input.env).connections[input.connection];
          return { data: input, obsolete: [current] };
        }),
    },
    "environment rename": {
      input: S.Struct({ env: name, name }),
      browser: true,
      run: ({ env, name }) =>
        edit((catalog) => {
          rename(catalog.environments, env, name, environment(catalog, env));
          return data({ env: name });
        }),
    },
    "environment remove": {
      input: S.Struct({ env: name }),
      browser: true,
      run: ({ env }) =>
        edit((catalog) => {
          const obsolete = Object.values(environment(catalog, env).connections);
          delete catalog.environments[env];
          return { data: { env }, obsolete };
        }),
    },
    "config list": {
      input: empty,
      browser: false,
      run: () => Effect.map(readCatalog, (c) => data(c.settings)),
    },
    "config set": {
      input: S.Struct(fields).check(S.makeFilter((p) => Object.keys(p).length > 0)),
      browser: true,
      run: (patch) =>
        edit((c) => data(Object.assign(c.settings, patch))).pipe(
          Effect.tap(({ data: settings }) => {
            control.configure(settings);
            return db.keep(settings.poolIdleTimeoutMs);
          }),
          Effect.uninterruptible
        ),
    },
    history: {
      input: empty,
      browser: true,
      run: () =>
        Effect.map(readCatalog, (c) => data({ entries: log.latest(c.settings.historyLimit) })),
    },
    databases: {
      input: S.Struct(some),
      browser: true,
      run: (input, terminal) =>
        record("databases", terminal, (catalog, named) =>
          Effect.gen(function* () {
            const { env, connection, item } = yield* attempt(() =>
              chooseConnection(catalog, input)
            );
            named({ env, connection });
            const reply = yield* load({ env, connection }, item);
            return data({ env, connection, ...reply.data });
          })
        ),
    },
    collections: {
      input: S.Struct(target),
      browser: true,
      run: (input, terminal) =>
        documents("collections", terminal, input, (client, db, signal) =>
          client.collections(db, signal)
        ),
    },
    tables: {
      input: S.Struct(target),
      browser: false,
      run: (input, terminal) =>
        tables("tables", terminal, input, (client, db, signal) => client.tables(db, signal)),
    },
    describe: {
      input: S.Struct({ ...target, name: source, format }),
      browser: false,
      run: (input, terminal) => {
        const { name, format } = input;
        return query(
          "describe",
          terminal,
          input,
          (t) =>
            db.use<Described>(t, async (client, signal) => {
              if (providerInfo(t.provider)?.kind === "sql")
                return (client as SqlClient).describe(t.db, name, signal);
              const collection = { collection: name, format: format ?? "ejson" };
              const found = await (client as DocumentClient).describe(t.db, collection, signal);
              return { ...collection, ...found };
            }),
          documentFormat(format)
        );
      },
    },
    query: {
      input: S.Struct({ ...target, sql: S.String.check(S.isNonEmpty()), params: text, limit }),
      browser: false,
      run: (input, terminal) =>
        tables("query", terminal, input, (client, db, signal) => client.query(db, input, signal)),
    },
    count: {
      input: S.Struct({ ...target, collection: source, filter: text }),
      browser: true,
      run: (input, terminal) =>
        documents("count", terminal, input, async (client, db, signal) => ({
          collection: input.collection,
          count: await client.count(db, input, signal),
        })),
    },
    find: {
      input: S.Struct({
        ...target,
        collection: source,
        format,
        limit,
        skip: S.optionalKey(integer([0, LIMITS.skip])),
        filter: text,
        sort: text,
        projection: text,
      }),
      browser: true,
      run: (input, terminal) =>
        documents("find", terminal, input, async (client, db, signal) => {
          const { collection, format = "ejson" } = input;
          return { collection, format, ...(await client.find(db, { ...input, format }, signal)) };
        }),
    },
    aggregate: {
      input: S.Struct({ ...target, collection: source, format, limit, pipeline: S.String }),
      browser: false,
      run: (input, terminal) =>
        documents("aggregate", terminal, input, async (client, db, signal) => {
          const { collection, format = "ejson" } = input;
          const found = await client.aggregate(db, { ...input, format }, signal);
          return { collection, format, ...found };
        }),
    },
    run: {
      input: S.Struct({
        ...target,
        format,
        path: S.String.check(S.makeFilter(isAbsolute)),
        cwd: S.String.check(S.makeFilter(isAbsolute)),
        timeoutMs: fields.scriptTimeoutMs,
        args: S.optionalKey(S.Json.check(S.makeFilter(exactNumbers))),
      }),
      browser: false,
      run: (input, terminal) =>
        query(
          "run",
          terminal,
          input,
          (target, catalog) => {
            const {
              path,
              cwd,
              format = "ejson",
              args = {},
              timeoutMs = catalog.settings.scriptTimeoutMs,
            } = input;
            const shown = providerInfo(target.provider)?.kind === "sql" ? {} : { format };
            return scripts
              .run({ target, path, cwd, format, args, timeoutMs }, (other) =>
                Effect.flatMap(decodeTarget(other), (valid) => resolve(catalog, valid))
              )
              .pipe(Effect.map((value) => ({ ...shown, value })));
          },
          documentFormat(input.format)
        ),
    },
    "server status": {
      input: empty,
      browser: false,
      run: () => Effect.sync(() => data(control.status())),
    },
    "server stop": {
      input: S.Struct({ whenIdle: S.optionalKey(S.Boolean) }),
      browser: false,
      run: ({ whenIdle }) =>
        whenIdle && control.busy()
          ? Effect.fail(new RunnelError("Busy"))
          : Effect.promise(async () => {
              await control.stop();
              return data({ stopped: true as const });
            }),
    },
    ui: {
      input: empty,
      browser: false,
      run: () =>
        Effect.promise(async () => data({ url: await control.link() })).pipe(
          Effect.uninterruptible
        ),
    },
  };
  return function invoke<K extends OperationName>(
    caller: "terminal" | "browser",
    operation: K,
    input: unknown
  ) {
    const spec: Operation<K> = operations[operation];
    if (!Object.hasOwn(operations, operation) || (caller === "browser" && !spec.browser))
      return Effect.fail(new RunnelError("Forbidden"));
    return S.decodeUnknownEffect(spec.input, { onExcessProperty: "error" })(input).pipe(
      Effect.mapError(() => new RunnelError("InputInvalid")),
      Effect.flatMap((value) => spec.run(value, caller === "terminal"))
    );
  };
}
