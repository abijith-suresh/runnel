import * as Effect from "effect/Effect";
import * as RcMap from "effect/RcMap";
import type { Scope } from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import {
  type ErrorCode,
  type Databases as Names,
  providerInfo,
  RunnelError,
  recognize,
} from "../protocol.ts";
import { providers } from "../providers/index.ts";
import type { Provider, ProviderClient } from "../providers/provider.ts";
import { readCredential } from "./credentials.ts";

type Connection = { provider: string; secretRef: string };
type Identity = { provider: string; host: string };

export interface Databases {
  identify(uri: string): Effect.Effect<Identity, RunnelError>;
  check(uri: string): Effect.Effect<Identity & { databases: Names | null }, RunnelError>;
  /** Borrows the shared client until the scope closes, without a deadline or a slot. */
  borrow(connection: Connection): Effect.Effect<ProviderClient, RunnelError, Scope>;
  /** Drops the shared client. Current borrowers keep it until they are done. */
  forget(connection: Connection): Effect.Effect<void>;
  /** Changes how long an unused client stays open. Zero keeps it open. */
  keep(poolIdleTimeoutMs: number): Effect.Effect<void>;
  use<A>(
    connection: Connection,
    run: (client: ProviderClient, signal: AbortSignal) => Promise<A>
  ): Effect.Effect<A, RunnelError>;
}

const failure = (error: unknown) =>
  error instanceof RunnelError ? error : new RunnelError("InternalError");

function load(provider: string) {
  const info = providerInfo(provider);
  return info
    ? Effect.tryPromise({ try: providers[info.id].client, catch: failure })
    : Effect.fail(new RunnelError("ProviderUnsupported"));
}

function identify(uri: string) {
  const info = recognize(uri);
  if (!info) return Effect.fail(new RunnelError("ConnectionInvalid"));
  return Effect.flatMap(load(info.id), (driver) =>
    Effect.try({ try: () => ({ provider: info.id, host: driver.hosts(uri) }), catch: failure })
  );
}

export function makeDatabases(poolIdleTimeoutMs: number): Effect.Effect<Databases, never, Scope> {
  return Effect.gen(function* () {
    const slots = yield* Semaphore.make(16);
    const scope = yield* Effect.scope;
    // Closing can take a while, so only a server that is stopping waits for it.
    const close = (client: ProviderClient) => {
      const closing = Effect.tryPromise(() => client.close()).pipe(
        Effect.timeout(1000),
        Effect.ignore
      );
      return Effect.suspend(() =>
        scope.state._tag === "Closed"
          ? closing
          : Effect.asVoid(
              Effect.forkIn(closing, scope, { startImmediately: true, uninterruptible: true })
            )
      );
    };
    const open = (driver: Provider, uri: string) =>
      Effect.acquireRelease(Effect.try({ try: () => driver.open(uri), catch: failure }), close);
    const clients = yield* RcMap.make({
      idleTimeToLive: () => poolIdleTimeoutMs || Infinity,
      // Read the credential while the driver loads. A script's connection can be removed any moment.
      lookup: ({ provider, secretRef }: Connection) =>
        Effect.all(
          [
            load(provider),
            Effect.tryPromise({ try: () => readCredential(secretRef), catch: failure }),
          ],
          { concurrency: "unbounded" }
        ).pipe(Effect.flatMap(([driver, uri]) => open(driver, uri))),
    });
    const deadline = (code: ErrorCode) =>
      Effect.timeoutOrElse({
        duration: 15000,
        orElse: () => Effect.fail(new RunnelError(code)),
      });
    const forget = ({ provider, secretRef }: Connection) =>
      RcMap.invalidate(clients, { provider, secretRef }).pipe(
        Effect.forkIn(scope, { startImmediately: true }),
        Effect.asVoid
      );
    const borrow = ({ provider, secretRef }: Connection) =>
      RcMap.get(clients, { provider, secretRef }).pipe(
        Effect.tapError(() => forget({ provider, secretRef }))
      );
    return {
      identify,
      forget,
      borrow,
      keep: (next) =>
        Effect.gen(function* () {
          if (next === poolIdleTimeoutMs) return;
          poolIdleTimeoutMs = next;
          // An open client keeps the lifetime it was opened with, so let the next use open another.
          for (const connection of yield* RcMap.keys(clients)) yield* forget(connection);
        }),
      check: (uri) =>
        Effect.gen(function* () {
          const identity = yield* identify(uri);
          const client = yield* open(yield* load(identity.provider), uri);
          const databases = yield* Effect.tryPromise({
            try: (signal) => client.databases(signal),
            catch: failure,
          }).pipe(
            Effect.catchIf(
              (error) => error.code === "PermissionDenied",
              () => Effect.succeed(null)
            )
          );
          return { ...identity, databases };
          // Nothing was written, so a slow database is simply out of reach.
        }).pipe(Effect.scoped, slots.withPermit, deadline("DatabaseUnavailable")),
      use: (connection, run) =>
        Effect.gen(function* () {
          const client = yield* borrow(connection);
          return yield* Effect.tryPromise({ try: (signal) => run(client, signal), catch: failure });
        }).pipe(
          Effect.scoped,
          // An interrupted operation may still own one of the client's sockets.
          Effect.onInterrupt(() => forget(connection)),
          slots.withPermit,
          deadline("DatabaseTimedOut")
        ),
    } satisfies Databases;
  });
}
