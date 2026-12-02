import type { ScriptOperation } from "./script-runner.js";
import { serverEnvironment } from "./server-process.js";
import type { workerOperations } from "./worker-operations.js";
import { decodeOperation, failure, type WorkerResult } from "./worker-protocol.js";
import { createWorkerSupervisor } from "./worker-supervisor.js";

type Operations = ReturnType<typeof workerOperations>;
export const scriptIdleTimeoutMs = 30_000;

/** Serialize database operations so credential replacement cannot retire a client in use. */
export function createServerOperations(
  directory: string,
  open: () => Promise<Operations> = async () => {
    const { workerOperations } = await import("./worker-operations.js");
    return workerOperations(directory);
  }
) {
  const scripts = createWorkerSupervisor(directory, {
    entrypoint: new URL("./script-child.js", import.meta.url),
    env: serverEnvironment(directory),
    shutdownTimeoutMs: 100,
    cooperativeCancel: true,
  });
  let scriptIdle: NodeJS.Timeout | undefined;
  let scriptRetirement: Promise<unknown> | undefined;
  let operations: Promise<Operations> | undefined;
  const queue = new Set<() => Promise<void>>();
  let active: AbortController | undefined;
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

  function closeIdlePools() {
    const retired = operations;
    operations = undefined;
    return retired?.then((current) => current.close()).catch(() => {});
  }
  function pump() {
    if (active) return;
    const next = queue.values().next().value;
    if (next) void next().finally(pump);
  }
  function transition(stop: boolean) {
    if (stop) stopped = true;
    if (changing) return changing;
    clearTimeout(scriptIdle);
    changing = Promise.allSettled([stop ? scripts.stop() : scripts.reset(), closeIdlePools()]).then(
      () => {
        changing = undefined;
      }
    );
    active?.abort(unavailable());
    // Admission is fenced while queued requests are settled.
    for (const pending of queue) void pending();
    return changing;
  }

  async function runScript(
    request: ScriptOperation,
    timeoutMs: number | undefined,
    signal: AbortSignal
  ) {
    clearTimeout(scriptIdle);
    let broker: ReturnType<Operations["scriptBroker"]> | undefined;
    let ended = false;
    try {
      await scriptRetirement;
      signal.throwIfAborted();
      return await scripts.execute(request, timeoutMs, signal, async (call) => {
        operations ??= open();
        const current = operations;
        const opened = await current.catch((error) => {
          if (operations === current) operations = undefined;
          throw error;
        });
        signal.throwIfAborted();
        if (ended) throw new Error("Script operation ended");
        broker ??= opened.scriptBroker(signal);
        return broker.call(call);
      });
    } finally {
      ended = true;
      await broker?.close();
      if (!stopped && !changing) {
        scriptIdle = setTimeout(() => {
          scriptRetirement = scripts.reset().finally(() => {
            scriptRetirement = undefined;
          });
        }, scriptIdleTimeoutMs);
        scriptIdle.unref();
      }
    }
  }

  return {
    async execute(input: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<WorkerResult> {
      if (signal?.aborted) return cancelled();
      if (stopped || changing) return unavailable();
      let request: ReturnType<typeof decodeOperation>;
      try {
        request = decodeOperation(input);
      } catch {
        return failure("RequestInvalid", "The operation request is invalid.");
      }

      if (queue.size >= 32)
        return failure("QueueFull", "The database operation queue is full. Retry later.");
      const script = request.operation === "run";
      const deadlineMs = script ? 0 : (timeoutMs ?? 15_000);
      if (!Number.isInteger(deadlineMs) || deadlineMs < 0 || deadlineMs > 2147483647)
        return failure("RequestInvalid", "The operation deadline is invalid.");

      return new Promise((finish) => {
        const controller = new AbortController();
        const cancel = () => {
          if (queue.delete(run)) {
            signal?.removeEventListener("abort", cancel);
            finish(cancelled());
          } else controller.abort(cancelled());
        };
        const run = async () => {
          queue.delete(run);
          if (stopped || changing) {
            signal?.removeEventListener("abort", cancel);
            finish(unavailable());
            return;
          }
          active = controller;
          const { signal: operationSignal } = controller;
          const deadline =
            deadlineMs === 0
              ? undefined
              : setTimeout(() => {
                  controller.abort(
                    failure(
                      "OperationTimedOut",
                      "The operation deadline expired. Database writes may already have occurred."
                    )
                  );
                }, deadlineMs);
          const aborted = Promise.withResolvers<WorkerResult>();
          const abort = () => aborted.resolve(operationSignal.reason as WorkerResult);
          operationSignal.addEventListener("abort", abort, { once: true });
          try {
            if (request.operation === "run") {
              const result = await runScript(request, timeoutMs, operationSignal);
              finish(operationSignal.aborted ? (operationSignal.reason as WorkerResult) : result);
              return;
            }
            operations ??= open();
            const current = operations;
            const execute = current.then(
              (opened) => {
                operationSignal.throwIfAborted();
                return opened.execute(request, operationSignal);
              },
              () => {
                if (operations === current) operations = undefined;
                return failure("WorkerUnavailable", "Cannot run the database operation.");
              }
            );
            const result = await Promise.race([execute, aborted.promise]);
            if (operationSignal.aborted) {
              // An unresponsive provider must not hold the next operation's pool queue.
              if (operations === current) void closeIdlePools();
              finish(operationSignal.reason as WorkerResult);
            } else finish(result);
          } catch {
            finish(
              operationSignal.aborted
                ? (operationSignal.reason as WorkerResult)
                : failure("WorkerUnavailable", "Cannot run the database operation.")
            );
          } finally {
            clearTimeout(deadline);
            operationSignal.removeEventListener("abort", abort);
            signal?.removeEventListener("abort", cancel);
            active = undefined;
          }
        };
        queue.add(run);
        signal?.addEventListener("abort", cancel, { once: true });
        pump();
      });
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
        active: active !== undefined || script.active,
        queued: queue.size + script.queued,
      };
    },
    closeIdlePools,
    reset: () => transition(false),
    stop: () => transition(true),
  };
}
