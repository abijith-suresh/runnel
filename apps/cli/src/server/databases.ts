import * as Effect from "effect/Effect";
import * as RcMap from "effect/RcMap";
import type { Scope } from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { type Databases as Names, RunnelError } from "../protocol.ts";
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
  use<A>(
    connection: Connection,
    run: (client: ProviderClient, signal: AbortSignal) => Promise<A>
  ): Effect.Effect<A, RunnelError>;
}

const failure = (error: unknown) =>
  error instanceof RunnelError ? error : new RunnelError("InternalError");

const mongodb = Effect.tryPromise({
  try: async () => (await import("../providers/mongodb/index.ts")).mongodb,
  catch: failure,
});

export function provider(name: string) {
  return name === "mongodb" ? mongodb : Effect.fail(new RunnelError("ProviderUnsupported"));
}

function identify(uri: string) {
  return Effect.flatMap(mongodb, (driver) =>
    Effect.try({
      try: () => {
        if (!driver.schemes.some((scheme) => uri.startsWith(`${scheme}://`)))
          throw new RunnelError("ConnectionInvalid");
        return { provider: driver.name, host: driver.hosts(uri) };
      },
      catch: failure,
    })
  );
}

function open(driver: Provider, uri: string) {
  return Effect.acquireRelease(
    Effect.try({ try: () => driver.open(uri), catch: failure }),
    (client) => Effect.tryPromise(() => client.close()).pipe(Effect.timeout(1000), Effect.ignore)
  );
}

export function makeDatabases(poolIdleTimeoutMs: number): Effect.Effect<Databases, never, Scope> {
  return Effect.gen(function* () {
    const slots = yield* Semaphore.make(16);
    const scope = yield* Effect.scope;
    const clients = yield* RcMap.make({
      idleTimeToLive: poolIdleTimeoutMs || Infinity,
      lookup: ({ provider: name, secretRef }: Connection) =>
        Effect.gen(function* () {
          const driver = yield* provider(name);
          const uri = yield* Effect.tryPromise({
            try: () => readCredential(secretRef),
            catch: failure,
          });
          return yield* open(driver, uri);
        }),
    });
    const deadline = Effect.timeoutOrElse({
      duration: 15000,
      orElse: () => Effect.fail(new RunnelError("DatabaseTimedOut")),
    });
    // Closing can take a while, so no caller waits for it.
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
      check: (uri) =>
        Effect.gen(function* () {
          const identity = yield* identify(uri);
          const client = yield* open(yield* provider(identity.provider), uri);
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
        }).pipe(Effect.scoped, slots.withPermit, deadline),
      use: (connection, run) =>
        Effect.gen(function* () {
          const client = yield* borrow(connection);
          return yield* Effect.tryPromise({ try: (signal) => run(client, signal), catch: failure });
        }).pipe(
          Effect.scoped,
          // An interrupted operation may still own one of the client's sockets.
          Effect.onInterrupt(() => forget(connection)),
          slots.withPermit,
          deadline
        ),
    } satisfies Databases;
  });
}
