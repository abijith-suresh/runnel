import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { lock } from "proper-lockfile";
import { type Catalog, type CatalogError, decodeCatalog, readCatalog } from "./catalog.js";
import { retryWindowsFileOperation } from "./daemon-state.js";

export type CatalogWriteError =
  | CatalogError
  | {
      readonly code: "CatalogBusy" | "CatalogTooLarge" | "CatalogChanged";
      readonly message: string;
    };
const unavailable = (): CatalogWriteError => ({
  code: "CatalogUnavailable",
  message: "Cannot update the Runnel catalog.",
});
const busy = (): CatalogWriteError => ({
  code: "CatalogBusy",
  message: "Another process is updating the catalog. Retry shortly.",
});

/**
 * Opaque snapshot for management clients. Never expose the underlying secret references.
 * The known-database cache is left out: a connection test or `ls --refresh` elsewhere does not
 * make a page's rename, remove or settings change stale.
 */
export const catalogRevision = (catalog: Catalog): string => {
  const environments = Object.entries(catalog.environments).map(([name, env]) => [
    name,
    Object.entries(env.connections).map(([connection, entry]) => [
      connection,
      entry.provider,
      entry.secretRef,
    ]),
  ]);
  return createHash("sha256")
    .update(JSON.stringify([catalog.schemaVersion, catalog.settings, environments]))
    .digest("hex");
};

/** Catalog commits and obsolete-secret cleanup must hold the same lock. */
export async function acquireCatalogLock(directory: string) {
  const resolved = await realpath(directory);
  const state = { compromised: false, committed: false };
  const release = await lock(join(resolved, "catalog.json"), {
    realpath: false,
    stale: 10000,
    update: 3000,
    retries: { retries: 10, factor: 1, minTimeout: 100, maxTimeout: 100 },
    onCompromised: () => {
      state.compromised = true;
    },
  });
  return { directory: resolved, release, state };
}

/** Serialize a read/modify/write transaction. The updater must not perform external side effects. */
export function updateCatalog<E>(
  directory: string,
  update: (catalog: Catalog) => Effect.Effect<Catalog, E>,
  expectedRevision?: string
): Effect.Effect<Catalog, E | CatalogWriteError> {
  const acquire = Effect.tryPromise({
    try: async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      return acquireCatalogLock(directory);
    },
    catch: (error) =>
      (error as NodeJS.ErrnoException).code === "ELOCKED" ? busy() : unavailable(),
  });
  return Effect.acquireUseRelease(
    acquire,
    (owner) =>
      Effect.gen(function* () {
        const current = yield* readCatalog(owner.directory);
        if (expectedRevision !== undefined && catalogRevision(current) !== expectedRevision)
          return yield* Effect.fail({
            code: "CatalogChanged" as const,
            message: "The catalog changed. Refresh before making another change.",
          });
        const next = yield* update(current);
        const validated = yield* decodeCatalog(next);
        const contents = `${JSON.stringify(validated, null, 2)}\n`;
        if (Buffer.byteLength(contents, "utf8") > 1024 * 1024)
          return yield* Effect.fail({
            code: "CatalogTooLarge" as const,
            message: "The catalog exceeds the 1 MiB size limit.",
          });
        yield* Effect.tryPromise({
          try: async () => {
            const destination = join(owner.directory, "catalog.json");
            try {
              if (!(await lstat(destination)).isFile()) throw { code: "CatalogInvalid" };
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
            const temporary = join(owner.directory, `.catalog-${randomUUID()}.tmp`);
            try {
              const file = await open(temporary, "wx", 0o600);
              try {
                await file.writeFile(contents);
                await file.sync();
              } finally {
                await file.close();
              }
              await retryWindowsFileOperation(async () => {
                if (owner.state.compromised) throw { code: "CatalogBusy" };
                await rename(temporary, destination);
              });
              owner.state.committed = true;
            } finally {
              await rm(temporary, { force: true }).catch(() => undefined);
            }
          },
          catch: (error): CatalogWriteError => {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "CatalogBusy") return busy();
            if (code === "CatalogInvalid")
              return { code, message: "The catalog must be a regular file." };
            return unavailable();
          },
        }).pipe(Effect.uninterruptible);
        return validated;
      }),
    (owner) =>
      Effect.tryPromise({
        try: async () => {
          try {
            await owner.release();
          } catch (error) {
            // A committed catalog must not be reported as rolled back. Stale locks recover automatically.
            if (!owner.state.committed) throw error;
          }
        },
        catch: unavailable,
      })
  );
}
