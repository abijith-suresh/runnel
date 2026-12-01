import type { workerOperations } from "./worker-operations.js";
import { decodeOperation, failure, type WorkerResult } from "./worker-protocol.js";
import { createWorkerSupervisor } from "./worker-supervisor.js";

type Operations = ReturnType<typeof workerOperations>;

/** Serialize operations so credential replacement cannot retire a client in use. */
export function createServerOperations(
  directory: string,
  open: () => Promise<Operations> = async () => {
    const { workerOperations } = await import("./worker-operations.js");
    return workerOperations(directory);
  },
  scriptEntrypoint?: URL
) {
  const scripts = createWorkerSupervisor(
    directory,
    scriptEntrypoint ? { entrypoint: scriptEntrypoint } : {}
  );
  let operations: Promise<Operations> | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let active = false;
  let changing: Promise<void> | undefined;
  let stopped = false;
  const unavailable = () =>
    failure(
      stopped ? "WorkerStopped" : "WorkerRestarting",
      "The database operations are stopping."
    );
  const cancelled = () =>
    failure(
      "OperationCancelled",
      "The operation was cancelled. Database writes may already have occurred."
    );

  function transition(stop: boolean) {
    if (stop) stopped = true;
    if (changing) return changing;
    const retired = operations;
    operations = undefined;
    changing = Promise.allSettled([
      stop ? scripts.stop() : scripts.reset(),
      retired?.then((current) => current.close()),
      tail,
    ]).then(() => {
      changing = undefined;
    });
    return changing;
  }
  return {
    async execute(
      input: unknown,
      _timeoutMs?: number,
      signal?: AbortSignal
    ): Promise<WorkerResult> {
      if (signal?.aborted) return cancelled();
      if (stopped || changing) return unavailable();
      if (queued >= 32)
        return failure("QueueFull", "The database operation queue is full. Retry later.");
      let request: ReturnType<typeof decodeOperation>;
      try {
        request = decodeOperation(input);
      } catch {
        return failure("RequestInvalid", "The operation request is invalid.");
      }
      // Scripts have their own deadline and cancellation boundary. They do not hold the
      // server's database queue while running arbitrary JavaScript.
      if (request.operation === "run") return scripts.execute(request, undefined, signal);
      queued++;
      const result = tail.then(async () => {
        queued--;
        if (stopped || changing) return unavailable();
        if (signal?.aborted) return cancelled();
        active = true;
        try {
          operations ??= open();
          const execution = await (await operations).execute(request, signal);
          return stopped || changing ? unavailable() : signal?.aborted ? cancelled() : execution;
        } catch {
          operations = undefined;
          return failure("WorkerUnavailable", "Cannot run the database operation.");
        } finally {
          active = false;
        }
      });
      tail = result;
      return result;
    },
    status() {
      const script = scripts.status();
      return {
        state: stopped
          ? ("stopped" as const)
          : changing
            ? ("restarting" as const)
            : operations
              ? ("running" as const)
              : script.state,
        pid: script.pid,
        active: active || script.active,
        queued: queued + script.queued,
      };
    },
    reset: () => transition(false),
    stop: () => transition(true),
  };
}
