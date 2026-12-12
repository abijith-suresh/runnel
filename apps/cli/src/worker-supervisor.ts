import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  decodeOperation,
  decodeResponse,
  failure,
  type WorkerOperation,
  type WorkerResult,
} from "./worker-protocol.js";

interface Pending {
  id: string;
  request: Extract<WorkerOperation, { operation: "run" }>;
  deadline?: number;
  finish: (result: WorkerResult) => void;
  timer?: NodeJS.Timeout;
  detach?: () => void;
}
interface Session {
  child: ChildProcess;
  ready: Promise<boolean>;
  markReady: (ready: boolean) => void;
  exited: Promise<{ code: number | null }>;
  fenced: boolean;
  startup?: NodeJS.Timeout;
  stopping?: Promise<void>;
}
interface Options {
  entrypoint: URL;
  env?: NodeJS.ProcessEnv;
  startupTimeoutMs?: number;
  /** Grace window for a requested shutdown before the child is killed. */
  shutdownTimeoutMs?: number;
}

/**
 * One supervised script child, one script at a time and no automatic replay. A script's deadline
 * includes its time in the queue. Cancelling or timing out the active script asks the child to
 * clean up, kills it after the grace window, and leaves other callers' queued scripts in place.
 */
export function createWorkerSupervisor(directory: string, options: Options) {
  const queue: Pending[] = [];
  let session: Session | undefined;
  let active: Pending | undefined;
  let dispatching = false;
  let stopped = false;
  let changing: Promise<void> | undefined;
  const settle = (pending: Pending, result: WorkerResult) => {
    clearTimeout(pending.timer);
    pending.detach?.();
    pending.finish(result);
  };
  const failPending = (result: WorkerResult) => {
    if (active) settle(active, result);
    active = undefined;
    for (const pending of queue.splice(0)) settle(pending, result);
  };
  const kill = (current: Session) => {
    try {
      // Cancellation and protocol failures must work even when the child's event loop is blocked.
      current.child.kill("SIGKILL");
    } catch {
      /* The actual child close remains authoritative. */
    }
  };
  /** Resolves only when the child has exited. */
  const shutdown = (current: Session, graceful: boolean): Promise<void> => {
    current.fenced = true;
    current.markReady(false);
    clearTimeout(current.startup);
    if (!graceful || !current.child.connected) kill(current);
    if (current.stopping) return current.stopping;
    let timer: NodeJS.Timeout | undefined;
    if (graceful && current.child.connected) {
      timer = setTimeout(() => kill(current), options.shutdownTimeoutMs ?? 2000);
      try {
        current.child.send({ type: "shutdown" }, (error) => {
          if (error) kill(current);
        });
      } catch {
        kill(current);
      }
    }
    current.stopping = current.exited.then(() => clearTimeout(timer));
    return current.stopping;
  };
  /** Fence a child. A graceful stop keeps the queue and settles the active script after exit. */
  const broken = (current: Session, result: WorkerResult, graceful = false) => {
    if (session !== current || current.fenced) return;
    const exited = shutdown(current, graceful);
    if (active) {
      const retired = active;
      active = undefined;
      clearTimeout(retired.timer);
      retired.detach?.();
      void exited.then(() => settle(retired, result));
    }
    if (!graceful) failPending(result);
  };
  const protocolError = (kind: "invalid" | "unexpected") =>
    failure(
      "WorkerProtocolError",
      `The database worker returned an ${kind} response. Requests were not retried. Database writes may already have occurred.`
    );
  const start = (): Session => {
    const child = fork(options.entrypoint, [], {
      env: { ...(options.env ?? process.env), RUNNEL_HOME: directory },
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "json",
      windowsHide: true,
    });
    const ready = Promise.withResolvers<boolean>();
    const exited = Promise.withResolvers<{ code: number | null }>();
    let announced = false;
    const current: Session = {
      child,
      fenced: false,
      ready: ready.promise,
      markReady: ready.resolve,
      exited: exited.promise,
    };
    session = current;
    current.startup = setTimeout(() => {
      broken(current, failure("WorkerUnavailable", "The database worker did not start in time."));
    }, options.startupTimeoutMs ?? 10000);
    child.on("message", (input) => {
      // A fenced child cannot deliver late results or readiness into a replacement session.
      if (session !== current || current.fenced) return;
      let message: ReturnType<typeof decodeResponse>;
      try {
        message = decodeResponse(input);
      } catch {
        broken(current, protocolError("invalid"));
        return;
      }
      if (message.type === "ready" && !announced) {
        announced = true;
        clearTimeout(current.startup);
        ready.resolve(true);
      } else if (message.type === "result" && announced && active?.id === message.id) {
        const completed = active;
        active = undefined;
        settle(completed, message.result);
        void pump();
      } else broken(current, protocolError("unexpected"));
    });
    child.on("disconnect", () => {
      if (session !== current) return;
      if (current.fenced) {
        kill(current);
        return;
      }
      // A process exit also disconnects IPC. Fence immediately, but classify the failure
      // from its actual exit rather than racing disconnect against the close event.
      current.fenced = true;
      const retired = [...(active ? [active] : []), ...queue.splice(0)];
      active = undefined;
      for (const pending of retired) {
        clearTimeout(pending.timer);
        pending.detach?.();
      }
      void shutdown(current, false);
      void current.exited.then(({ code }) => {
        const result = failure(
          code === null ? "WorkerUnavailable" : "WorkerCrashed",
          "The worker exited or lost its IPC channel. Requests were not retried. Database writes may already have occurred."
        );
        for (const pending of retired) settle(pending, result);
      });
    });
    child.on("error", () => {
      ready.resolve(false);
      if (current.fenced) kill(current);
      else
        broken(
          current,
          failure("WorkerUnavailable", "Cannot start or communicate with the database worker.")
        );
    });
    child.once("close", (code) => {
      clearTimeout(current.startup);
      ready.resolve(false);
      if (session === current) {
        if (!current.fenced)
          failPending(
            failure(
              "WorkerCrashed",
              "The database worker exited. Requests were not retried. Database writes may already have occurred."
            )
          );
        session = undefined;
      }
      exited.resolve({ code });
      void pump();
    });
    return current;
  };
  const pump = async () => {
    if (dispatching || active || changing || stopped || queue.length === 0) return;
    dispatching = true;
    try {
      if (session?.fenced) await session.exited;
      if (changing || stopped || queue.length === 0) return;
      const current = session ?? start();
      if (!(await current.ready) || current.fenced || session !== current || changing || stopped)
        return;
      const next = queue.shift();
      if (!next) return;
      clearTimeout(next.timer);
      const remaining =
        next.deadline === undefined ? undefined : Math.ceil(next.deadline - performance.now());
      if (remaining !== undefined && remaining <= 0) {
        settle(next, failure("OperationTimedOut"));
        return;
      }
      active = next;
      if (remaining !== undefined)
        // The child enforces the deadline cooperatively; this bounds a script that ignores it.
        next.timer = setTimeout(
          () =>
            broken(
              current,
              failure(
                "OperationTimedOut",
                "The operation deadline expired. The worker was stopped without replay. Database writes may already have occurred."
              ),
              true
            ),
          remaining + 100
        );
      const request =
        remaining === undefined ? next.request : { ...next.request, timeoutMs: remaining };
      current.child.send({ type: "request", id: next.id, request }, (error) => {
        if (error)
          broken(
            current,
            failure(
              "WorkerUnavailable",
              "Cannot communicate with the database worker. Requests were not retried. Database writes may already have occurred."
            )
          );
      });
    } catch {
      failPending(
        failure("WorkerUnavailable", "Cannot start or communicate with the database worker.")
      );
    } finally {
      dispatching = false;
      if (!active && !changing && !stopped && queue.length > 0) void pump();
    }
  };
  const transition = (permanent: boolean): Promise<void> => {
    if (permanent) stopped = true;
    if (changing) return changing;
    failPending(
      failure(
        permanent ? "WorkerStopped" : "WorkerRestarted",
        "The database worker was stopped. Requests were not retried. Database writes may already have occurred."
      )
    );
    changing = (session ? shutdown(session, true) : Promise.resolve()).finally(() => {
      changing = undefined;
    });
    return changing;
  };
  return {
    execute(input: unknown, signal?: AbortSignal): Promise<WorkerResult> {
      const cancelled = () =>
        failure(
          "OperationCancelled",
          "The attached operation was cancelled and was not retried. Database writes may already have occurred."
        );
      if (signal?.aborted) return Promise.resolve(cancelled());
      if (stopped)
        return Promise.resolve(
          failure("WorkerStopped", "The database worker supervisor is stopped.")
        );
      if (changing)
        return Promise.resolve(
          failure("WorkerRestarting", "The database worker is restarting. Retry after it finishes.")
        );
      if (queue.length >= 32)
        return Promise.resolve(
          failure("QueueFull", "The database operation queue is full. Retry later.")
        );
      let request: WorkerOperation;
      try {
        request = decodeOperation(input);
        if (request.operation !== "run") throw new Error("Scripts only");
      } catch {
        return Promise.resolve(
          failure(
            "RequestInvalid",
            "The operation request is invalid or exceeds the IPC size limit."
          )
        );
      }
      const script = request;
      return new Promise((finish) => {
        const pending: Pending = { id: randomUUID(), request: script, finish };
        const cancel = () => {
          if (active === pending && session) {
            broken(session, cancelled(), true);
          } else {
            const index = queue.indexOf(pending);
            if (index >= 0) {
              queue.splice(index, 1);
              settle(pending, cancelled());
            }
          }
        };
        queue.push(pending);
        if (script.timeoutMs > 0) {
          pending.deadline = performance.now() + script.timeoutMs;
          pending.timer = setTimeout(() => {
            const index = queue.indexOf(pending);
            if (index < 0) return;
            queue.splice(index, 1);
            settle(
              pending,
              failure(
                "OperationTimedOut",
                "The script deadline expired while waiting in the queue."
              )
            );
          }, script.timeoutMs);
        }
        if (signal) {
          signal.addEventListener("abort", cancel, { once: true });
          pending.detach = () => signal.removeEventListener("abort", cancel);
        }
        void pump();
      });
    },
    status: () =>
      ({
        state: stopped
          ? session
            ? "stopping"
            : "stopped"
          : changing || session?.fenced
            ? "restarting"
            : session
              ? "running"
              : "idle",
        pid: session?.child.pid,
        active: active !== undefined,
        queued: queue.length,
      }) as const,
    reset: () => transition(false),
    stop: () => transition(true),
  };
}
