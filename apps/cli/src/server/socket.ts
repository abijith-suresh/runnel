import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { chmod, lstat, rm, rmdir } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { dirname } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import {
  ERRORS,
  type ErrorCode,
  LIMITS,
  type OperationName,
  type Reply,
  type Request,
  RunnelError,
  type ServerRecord,
} from "../protocol.ts";
import { missing, privateDirectory, replace, retryWindows } from "../shared/files.ts";
import { readFrame } from "../shared/frame.ts";
import { type Runtime, version } from "../shared/runtime.ts";
import { readCatalog } from "./catalog.ts";
import { makeDatabases } from "./databases.ts";
import { history } from "./history.ts";
import type { startHttp } from "./http.ts";
import { makeOperations } from "./operations.ts";
import { makeScriptRunner } from "./scripts.ts";
import { defaults } from "./settings.ts";

export type Dispatch = (
  caller: "terminal" | "browser",
  operation: OperationName,
  input: unknown,
  signal: AbortSignal
) => Promise<Reply<unknown>>;
const fail = (code: ErrorCode, message: string = ERRORS[code]) => ({
  ok: false as const,
  error: { code, message },
});

async function accept(socket: Socket, token: Buffer, dispatch: Dispatch) {
  socket.setTimeout(2000, () => socket.destroy());
  const controller = new AbortController();
  socket.once("close", () => controller.abort());
  try {
    const request = await readFrame<Request>(socket);
    if (
      typeof request?.token !== "string" ||
      Buffer.byteLength(request.token) !== token.length ||
      !timingSafeEqual(Buffer.from(request.token), token)
    ) {
      socket.end(`${JSON.stringify(fail("Unauthorized"))}\n`);
      return;
    }
    socket.setTimeout(0);
    const result = await dispatch("terminal", request.operation, request.input, controller.signal);
    const text = JSON.stringify(result);
    socket.end(
      `${Buffer.byteLength(text) > LIMITS.messageBytes ? JSON.stringify(fail("ResultTooLarge")) : text}\n`
    );
  } catch (error) {
    if (!socket.destroyed)
      socket.end(
        `${JSON.stringify(fail(error instanceof RunnelError ? error.code : "InternalError"))}\n`
      );
  }
}

export function serve(paths: Runtime, record: ServerRecord, report: (error: unknown) => void) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let settings = yield* readCatalog.pipe(
          Effect.map((c) => c.settings),
          Effect.orElseSucceed(() => defaults)
        );
        const db = yield* makeDatabases(settings.poolIdleTimeoutMs);
        const runScript = yield* makeScriptRunner(db);
        const log = history(settings.historyLimit);
        let active = 0;
        const drained = Promise.withResolvers<void>();
        const stopping = Latch.makeUnsafe();
        let idle: NodeJS.Timeout | undefined;
        let browser: ReturnType<typeof startHttp> | undefined;
        let browserUntil: (() => number) | undefined;

        function armIdle() {
          if (!settings.idleTimeoutMs || active || stopping.isOpen()) return;
          const check = () => {
            const left = (browserUntil?.() ?? 0) - Date.now();
            if (left > 0) idle = setTimeout(check, left);
            else void stop();
          };
          // A client needs time to connect to the server it just started.
          idle = setTimeout(check, Math.max(1000, settings.idleTimeoutMs));
        }
        function stop() {
          if (stopping.openUnsafe()) {
            clearTimeout(idle);
            setTimeout(() => process.exit(1), 10000).unref();
            if (!active) drained.resolve();
          }
          return drained.promise;
        }
        const theme = () =>
          Effect.runPromise(
            readCatalog.pipe(
              Effect.map((c) => c.settings.theme),
              Effect.orElseSucceed(() => defaults.theme)
            )
          );
        const invoke = makeOperations(db, runScript, log, {
          status: () => ({
            running: true,
            pid: process.pid,
            version,
            rssBytes: process.memoryUsage.rss(),
            active,
          }),
          stop: async () => {
            await stop();
            // Read flush() after draining so it includes the last completed operation's entry.
            await log.flush();
          },
          busy: () => active > 0,
          // The idle timer restarts with these once this operation ends.
          configure: (next) => {
            settings = next;
          },
          cancel: stopping.whenOpen(Effect.fail(new RunnelError("Cancelled"))),
          async link() {
            browser ??= import("./http.ts")
              .then((m) => m.startHttp(dispatch, theme))
              .catch((error) => {
                browser = undefined;
                throw error;
              });
            const ui = await browser;
            browserUntil = ui.activeUntil;
            return ui.link();
          },
        });
        const dispatch: Dispatch = async (caller, operation, input, signal) => {
          if (stopping.isOpen()) return fail("ServerStopping");
          if (typeof operation !== "string") return fail("InputInvalid");
          const work = operation !== "server stop" && operation !== "server status";
          if (work) {
            clearTimeout(idle);
            active++;
          }
          try {
            const exit = await Effect.runPromiseExit(invoke(caller, operation, input), { signal });
            if (Exit.isSuccess(exit)) return { ok: true, ...exit.value };
            if (Cause.hasInterruptsOnly(exit.cause)) return fail("Cancelled");
            const error = Cause.squash(exit.cause);
            if (error instanceof RunnelError) return fail(error.code, error.message);
            throw error;
          } catch (error) {
            report(error);
            return fail("InternalError");
          } finally {
            if (work) {
              active--;
              if (stopping.isOpen() && !active) drained.resolve();
              armIdle();
            }
          }
        };

        yield* Effect.promise(async () => {
          const { endpoint } = record;
          const directory = dirname(endpoint);
          const removeRecord = () => retryWindows(() => rm(paths.record, { force: true }));
          await removeRecord();
          if (process.platform !== "win32") {
            privateDirectory(directory);
            const leftover = await lstat(endpoint).catch((error) => {
              if (!missing(error)) throw error;
            });
            if (leftover) {
              if (!leftover.isSocket()) throw new Error();
              await rm(endpoint);
            }
          }
          const token = Buffer.from(record.token);
          const server = createServer((socket) => void accept(socket, token, dispatch));
          server.maxConnections = 64;
          server.listen(endpoint);
          await once(server, "listening");
          server.on("error", (error) => {
            report(error);
            void stop();
          });
          if (process.platform !== "win32") await chmod(endpoint, 0o600);
          await replace(paths.record, JSON.stringify(record));
          for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, stop);
          armIdle();
          await drained.promise;
          await removeRecord();
          await Promise.all([
            new Promise<void>((resolve) => server.close(() => resolve())),
            browser?.then((ui) => ui.close()),
            log.flush(),
          ]);
          if (process.platform !== "win32" && directory !== paths.dir)
            await rmdir(directory).catch(() => {});
        });
      })
    )
  );
}
