import { fork } from "node:child_process";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { Scope } from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import {
  type ErrorCode,
  type Format,
  type Json,
  type Resolved,
  RunnelError,
  type Target,
} from "../protocol.ts";
import { type Databases, provider } from "./databases.ts";

export type ScriptTarget = Resolved & { provider: string; secretRef: string };
type Input = { path: string; args: Json; format: Format; timeoutMs: number; target: ScriptTarget };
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
  | { type: "session"; secretRef: string; id: string }
  | { type: "result"; value: Json }
  | { type: "error"; code: ErrorCode };

function execute(databases: Databases, input: Input, resolve: Resolve, deadline: number | null) {
  return Effect.gen(function* () {
    const driver = yield* provider(input.target.provider);
    const entry = driver.script;
    if (!entry) return yield* Effect.fail(new RunnelError("OperationUnsupported"));

    const sessions = new Map<string, string[]>();
    const exited = Promise.withResolvers<number | null>();
    let result: Effect.Effect<Json, RunnelError> = Effect.fail(new RunnelError("ScriptFailed"));
    const child = yield* Effect.try({
      try: () =>
        fork(entry, [], {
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
    child.on("error", () => child.kill("SIGKILL"));
    child.once("close", (code) => {
      finished.abort();
      exited.resolve(code);
    });
    child.on("message", (message: FromScript) => {
      switch (message.type) {
        case "session": {
          const ids = sessions.get(message.secretRef) ?? [];
          ids.push(message.id);
          sessions.set(message.secretRef, ids);
          break;
        }
        case "connect": {
          const { id, target } = message;
          Effect.runFork(
            resolve(target).pipe(
              Effect.match({
                onSuccess: (target) => send({ type: "resolved", id, target }),
                onFailure: (error) => send({ type: "rejected", id, code: error.code }),
              })
            ),
            { signal: finished.signal }
          );
          break;
        }
        case "result":
          result = Effect.succeed(message.value);
          break;
        case "error":
          result = Effect.fail(new RunnelError(message.code));
          break;
      }
    });
    const stop = Effect.gen(function* () {
      if (!finished.signal.aborted) {
        finished.abort();
        send({ type: "stop" });
        const kill = setTimeout(() => child.kill("SIGKILL"), 200);
        yield* Effect.promise(() => exited.promise);
        clearTimeout(kill);
      }
      // Even after a crash or a blocked event loop, the server has the session IDs.
      yield* Effect.forEach(
        sessions,
        ([secretRef, ids]) =>
          databases
            .use({ provider: driver.name, secretRef }, async (client) => client.endSessions?.(ids))
            .pipe(Effect.ignore),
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

export function makeScripts(databases: Databases): Effect.Effect<Scripts, never, Scope> {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const slots = yield* Semaphore.make(4);
    return {
      run: (input, resolve) =>
        Effect.gen(function* () {
          const deadline = input.timeoutMs ? Date.now() + input.timeoutMs : null;
          const task = execute(databases, input, resolve, deadline).pipe(slots.withPermit);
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
