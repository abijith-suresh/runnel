import { isAbsolute } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as S from "effect/Schema";
import {
  type ConnectionName,
  type Data,
  type Failure,
  type Input,
  type Json,
  LIMITS,
  type Databases as Names,
  type OperationName,
  RunnelError,
  type Target,
} from "../protocol.ts";
import {
  asRunnelError,
  type Catalog,
  database,
  entry,
  environment,
  get,
  makeEditor,
  name,
  readCatalog,
  rename,
} from "./catalog.ts";
import { readCredential } from "./credentials.ts";
import type { Databases } from "./databases.ts";
import type { history } from "./history.ts";
import type { Scripts, ScriptTarget } from "./scripts.ts";
import { fields, integer } from "./settings.ts";
import { resolve } from "./targets.ts";

function exactNumbers(value: Json): boolean {
  if (typeof value === "number")
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  return !value || typeof value !== "object" || Object.values(value).every(exactNumbers);
}

const empty = S.Record(S.String, S.Never);
const pair = { env: name, connection: name };
const credential = S.Struct({
  ...pair,
  uri: S.String.check(
    S.isNonEmpty(),
    S.makeFilter((s) => Buffer.byteLength(s) <= LIMITS.uriBytes)
  ),
});
const target = {
  env: S.optionalKey(name),
  connection: S.optionalKey(name),
  db: S.optionalKey(database),
};
const collection = S.String.check(S.isPattern(/^(?!.*:\/\/)[^\0]{1,1024}$/s));
const format = S.optionalKey(S.Literals(["ejson", "json"]));
const limit = S.optionalKey(integer([1, LIMITS.documents]));
const text = S.optionalKey(S.String);
const data = <T>(data: T) => ({ data });
const failure = ({ code, message }: RunnelError): Failure => ({ code, message });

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
};

function list(catalog: Catalog, overview: boolean, errors?: Map<string, Failure>) {
  const environments = Object.keys(catalog.environments)
    .sort()
    .map((env) => {
      const { connections } = environment(catalog, env);
      return {
        name: env,
        connections: Object.keys(connections)
          .sort()
          .map((name) => {
            const { provider, host, knownDatabases, refreshedAt, secretRef } = entry(catalog, {
              env,
              connection: name,
            });
            const refreshError = errors?.get(secretRef);
            return {
              name,
              provider,
              knownDatabases,
              refreshedAt,
              ...(overview ? { host: host ?? null } : {}),
              ...(refreshError ? { refreshError } : {}),
            };
          }),
      };
    });
  return { environments };
}
function cache({ databases }: Names) {
  return {
    knownDatabases: databases.filter(S.is(database)),
    refreshedAt: new Date().toISOString(),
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
    Effect.flatMap(readCatalog, (catalog) =>
      Effect.try({ try: () => entry(catalog, input), catch: asRunnelError })
    );
  function test(input: ConnectionName) {
    return Effect.gen(function* () {
      const current = yield* lookup(input);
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
        const connection = entry(catalog, input, current);
        Object.assign(connection, { host, ...cache(names) });
        return data(names);
      });
    });
  }

  function query<T>(
    operation: OperationName,
    terminal: boolean,
    input: Target,
    run: (target: ScriptTarget, catalog: Catalog) => Effect.Effect<T, RunnelError>
  ) {
    return Effect.gen(function* () {
      const catalog = yield* readCatalog;
      const { historyEnabled, historyLimit } = catalog.settings;
      const start = Date.now();
      let names: Partial<ConnectionName> = {};
      const work = Effect.gen(function* () {
        const target = yield* resolve(catalog, input);
        const { env, connection, db } = target;
        names = { env, connection };
        const result = yield* run(target, catalog).pipe(interruptOnStop);
        return data({ env, connection, db, ...result });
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

  const operations: { [K in OperationName]: Operation<K> } = {
    ls: {
      input: S.Struct({ refresh: S.optionalKey(S.Boolean) }),
      browser: false,
      run: ({ refresh }) =>
        Effect.gen(function* () {
          const catalog = yield* readCatalog;
          if (!refresh) return data(list(catalog, false));
          const errors = new Map<string, Failure>();
          const all = Object.entries(catalog.environments).flatMap(([env, group]) =>
            Object.entries(group.connections).map(([connection, item]) => ({
              env,
              connection,
              item,
            }))
          );
          yield* Effect.forEach(
            all,
            ({ env, connection, item }) =>
              test({ env, connection }).pipe(
                Effect.catch((error) =>
                  Effect.sync(() => errors.set(item.secretRef, failure(error)))
                )
              ),
            { concurrency: 16, discard: true }
          );
          return data(list(yield* readCatalog, false, errors));
        }),
    },
    overview: {
      input: empty,
      browser: true,
      run: () =>
        Effect.map(readCatalog, (catalog) =>
          data({ settings: catalog.settings, ...list(catalog, true) } as Data<"overview">)
        ),
    },
    add: {
      input: credential,
      browser: true,
      run: ({ env, connection, uri }) =>
        Effect.gen(function* () {
          const { provider, host } = yield* db.identify(uri);
          return yield* edit(async (catalog, store) => {
            const group = get(catalog.environments, env) ?? { connections: {} };
            if (get(group.connections, connection)) throw new RunnelError("NameTaken");
            catalog.environments[env] = group;
            group.connections[connection] = {
              provider,
              host,
              secretRef: await store(uri),
              knownDatabases: [],
              refreshedAt: null,
            };
            return data({ env, connection, provider });
          });
        }),
    },
    "connection rotate": {
      input: credential,
      browser: true,
      run: ({ env, connection, uri }) =>
        Effect.gen(function* () {
          const input = { env, connection };
          const expected = yield* lookup(input);
          const { provider, host, databases } = yield* db.check(uri).pipe(interruptOnStop);
          return yield* edit(async (catalog, store) => {
            const current = entry(catalog, input, expected);
            const known = databases ? cache(databases) : { refreshedAt: null };
            Object.assign(current, { provider, host, ...known, secretRef: await store(uri) });
            return { data: input, obsolete: [expected] };
          });
        }),
    },
    "connection test": { input: S.Struct(pair), browser: true, run: test },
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
    "settings get": {
      input: empty,
      browser: false,
      run: () => Effect.map(readCatalog, (c) => data(c.settings)),
    },
    "settings set": {
      input: S.Struct(fields).check(S.makeFilter((p) => Object.keys(p).length > 0)),
      browser: true,
      run: (patch) => edit((c) => data(Object.assign(c.settings, patch))),
    },
    history: {
      input: empty,
      browser: true,
      run: () =>
        Effect.map(readCatalog, (c) => data({ entries: log.latest(c.settings.historyLimit) })),
    },
    list: {
      input: S.Struct(target),
      browser: true,
      run: (input, terminal) =>
        query("list", terminal, input, (t) =>
          db.use(t, (client, signal) => client.collections(t.db, signal))
        ),
    },
    describe: {
      input: S.Struct({ ...target, collection, format }),
      browser: false,
      run: (input, terminal) =>
        query("describe", terminal, input, (t) =>
          db.use(t, async (client, signal) => {
            const { collection, format = "ejson" } = input;
            return {
              collection,
              format,
              ...(await client.describe(t.db, { collection, format }, signal)),
            };
          })
        ),
    },
    count: {
      input: S.Struct({ ...target, collection, filter: text }),
      browser: true,
      run: (input, terminal) =>
        query("count", terminal, input, (t) =>
          db.use(t, async (client, signal) => ({
            collection: input.collection,
            count: await client.count(t.db, input, signal),
          }))
        ),
    },
    find: {
      input: S.Struct({
        ...target,
        collection,
        format,
        limit,
        skip: S.optionalKey(integer([0, LIMITS.skip])),
        filter: text,
        sort: text,
        projection: text,
      }),
      browser: true,
      run: (input, terminal) =>
        query("find", terminal, input, (t) =>
          db.use(t, async (client, signal) => {
            const { collection, format = "ejson" } = input;
            return {
              collection,
              format,
              ...(await client.find(t.db, { ...input, format }, signal)),
            };
          })
        ),
    },
    aggregate: {
      input: S.Struct({ ...target, collection, format, limit, pipeline: S.String }),
      browser: false,
      run: (input, terminal) =>
        query("aggregate", terminal, input, (t) =>
          db.use(t, async (client, signal) => {
            if (!client.aggregate) throw new RunnelError("OperationUnsupported");
            const { collection, format = "ejson" } = input;
            return {
              collection,
              format,
              ...(await client.aggregate(t.db, { ...input, format }, signal)),
            };
          })
        ),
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
        query("run", terminal, input, (target, catalog) => {
          const {
            path,
            cwd,
            format = "ejson",
            args = {},
            timeoutMs = catalog.settings.scriptTimeoutMs,
          } = input;
          return scripts
            .run({ target, path, cwd, format, args, timeoutMs }, (other) => resolve(catalog, other))
            .pipe(Effect.map((value) => ({ format, value })));
        }),
    },
    "server status": {
      input: empty,
      browser: true,
      run: () => Effect.sync(() => data(control.status())),
    },
    "server stop": {
      input: S.Struct({ whenIdle: S.optionalKey(S.Boolean) }),
      browser: true,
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
