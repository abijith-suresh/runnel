import { fork } from "node:child_process";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import {
  ERRORS,
  type ErrorCode,
  type Format,
  type Json,
  providerInfo,
  type Resolved,
  RunnelError,
  type Target,
} from "../protocol.ts";
import type { ProviderClient } from "../providers/provider.ts";
import { parseResult } from "../shared/json.ts";
import type { Databases } from "./databases.ts";

export type ScriptTarget = Resolved & { provider: string; secretRef: string };
type Input = {
  path: string;
  cwd: string;
  args: Json;
  format: Format;
  timeoutMs: number;
  target: ScriptTarget;
};
type Resolve = (target: Target) => Effect.Effect<ScriptTarget, RunnelError>;
export interface Scripts {
  run(input: Input, resolve: Resolve): Effect.Effect<Json, RunnelError>;
}

export type ToScript =
  | { type: "run"; input: Input; deadline: number | null }
  | { type: "resolved"; id: number; target: ScriptTarget }
  | { type: "rejected"; id: number; code: ErrorCode }
  | { type: "stop" };
export type FromScript =
  | { type: "connect"; id: number; target: Target }
  | { type: "session"; secretRef: string; id: string; ended: boolean }
  /** From an SQL database as text, which can hold numbers with more digits than JavaScript keeps. */
  | { type: "result"; value: Json; exact?: false }
  | { type: "result"; value: string; exact: true }
  | { type: "error"; code: ErrorCode };

/** Only a code leaves the script's process, so say where the rest is. */
const scriptError = (code: ErrorCode) =>
  new RunnelError(
    code,
    code === "QueryInvalid" || code === "ConstraintViolated"
      ? `${ERRORS[code]} To see why, catch the error in the script and return its message.`
      : undefined
  );

function execute(databases: Databases, input: Input, resolve: Resolve, deadline: number | null) {
  return Effect.gen(function* () {
    const info = providerInfo(input.target.provider);
    if (!info) return yield* Effect.fail(new RunnelError("ProviderUnsupported"));

    const scope = yield* Effect.scope;
    const sessions = new Map<string, { client: Promise<ProviderClient>; ids: Set<string> }>();
    /** Before the script can use a connection, because that may be removed any moment. */
    const hold = ({ provider, secretRef }: ScriptTarget) => {
      if (sessions.has(secretRef)) return;
      const client = Effect.runPromise(
        databases.borrow({ provider, secretRef }).pipe(Effect.provideService(Scope.Scope, scope))
      );
      client.catch(() => {});
      sessions.set(secretRef, { client, ids: new Set() });
    };
    const exited = Promise.withResolvers<number | null>();
    let result: Effect.Effect<Json, RunnelError> = Effect.fail(new RunnelError("ScriptFailed"));
    hold(input.target);
    const child = yield* Effect.try({
      try: () =>
        fork(new URL("./script.js", import.meta.url), [String(process.pid)], {
          cwd: input.cwd,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          execArgv: [],
          windowsHide: true,
        }),
      catch: () => new RunnelError("ScriptFailed"),
    });
    const send = (message: ToScript) => {
      if (child.connected) child.send(message);
    };
    const finished = new AbortController();
    const gone = new AbortController();
    child.on("error", () => child.kill("SIGKILL"));
    child.once("close", (code) => {
      finished.abort();
      gone.abort();
      exited.resolve(code);
    });
    child.on("message", (message: FromScript) => {
      switch (message.type) {
        case "session": {
          const ids = sessions.get(message.secretRef)?.ids;
          if (message.ended) ids?.delete(message.id);
          else ids?.add(message.id);
          break;
        }
        case "connect": {
          const { id, target } = message;
          Effect.runFork(
            resolve(target).pipe(
              Effect.match({
                onSuccess: (target) => {
                  hold(target);
                  send({ type: "resolved", id, target });
                },
                onFailure: (error) => send({ type: "rejected", id, code: error.code }),
              })
            ),
            { signal: finished.signal }
          );
          break;
        }
        case "result":
          result = Effect.succeed(message.exact ? parseResult(message.value) : message.value);
          break;
        case "error":
          result = Effect.fail(scriptError(message.code));
          break;
      }
    });
    const held = () => [...sessions.values()].filter(({ ids }) => ids.size);
    /**
     * Ends a blocked script. While it lives, its database connections are surely its own, and a
     * request to cancel is all that works when the database has no connection left to log in with.
     */
    async function kill() {
      const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(1000)]);
      const { promise: over, resolve } = Promise.withResolvers<void>();
      signal.addEventListener("abort", () => resolve());
      const cancelled = held().map(async ({ client, ids }) =>
        (await client).cancelSessions?.([...ids], signal)
      );
      await Promise.race([Promise.allSettled(cancelled), over]);
      child.kill("SIGKILL");
    }
    const stop = Effect.gen(function* () {
      if (!finished.signal.aborted) {
        finished.abort();
        send({ type: "stop" });
        const timer = setTimeout(kill, 200);
        yield* Effect.promise(() => exited.promise);
        clearTimeout(timer);
      }
      // Even after a crash or a blocked event loop, the server has the session IDs.
      yield* Effect.forEach(
        held(),
        ({ client, ids }) =>
          Effect.tryPromise(async () => (await client).endSessions?.([...ids])).pipe(Effect.ignore),
        { concurrency: "unbounded", discard: true }
      ).pipe(Effect.timeout(2000), Effect.ignore);
    });
    return yield* Effect.gen(function* () {
      send({ type: "run", input, deadline });
      const status = yield* Effect.promise(() => exited.promise);
      if (status !== 0) return yield* Effect.fail(new RunnelError("ScriptFailed"));
      return yield* result;
    }).pipe(Effect.ensuring(stop));
  });
}

export function makeScripts(databases: Databases): Effect.Effect<Scripts, never, Scope.Scope> {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const slots = yield* Semaphore.make(4);
    return {
      run: (input, resolve) =>
        Effect.gen(function* () {
          const deadline = input.timeoutMs ? Date.now() + input.timeoutMs : null;
          const task = execute(databases, input, resolve, deadline).pipe(
            Effect.scoped,
            slots.withPermit
          );
          const timed =
            deadline === null
              ? task
              : Effect.timeoutOrElse(task, {
                  duration: input.timeoutMs,
                  orElse: () => Effect.fail(new RunnelError("ScriptTimedOut")),
                });
          const fiber = yield* Effect.forkChild(timed);
          return yield* Fiber.join(Fiber.runIn(fiber, scope));
        }),
    } satisfies Scripts;
  });
}
