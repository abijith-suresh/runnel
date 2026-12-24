import type Client from "pg/lib/client.js";
import { end, reset, stop } from "./client.ts";

/** Few, because each one is a process on the database's server. */
const MAX_CLIENTS = 4;
const IDLE_MS = 60000;

/** The clients of one database. A client serves one caller at a time and starts clean for each. */
export function makePool(connect: (signal: AbortSignal) => Promise<Client>) {
  const idle: { client: Client; timer: NodeJS.Timeout }[] = [];
  const waiting = new Set<() => void>();
  const ending = new Set<Promise<unknown>>();
  const open = new Set<Client>();
  let connecting = 0;
  let closed = false;

  function wake() {
    const [next] = waiting;
    next?.();
  }
  /** `close` waits for these. */
  function track(work: Promise<unknown>) {
    ending.add(work);
    void work.catch(() => {}).then(() => ending.delete(work));
  }
  async function take(signal: AbortSignal) {
    while (!idle.length && open.size + connecting >= MAX_CLIENTS && !signal.aborted)
      await new Promise<void>((resolve) => {
        const go = () => {
          waiting.delete(go);
          signal.removeEventListener("abort", go);
          resolve();
        };
        waiting.add(go);
        signal.addEventListener("abort", go);
      });
    if (signal.aborted) {
      wake();
      throw signal.reason;
    }
    const found = idle.pop();
    if (found) {
      clearTimeout(found.timer);
      return found.client;
    }
    connecting++;
    try {
      const client = await connect(signal);
      open.add(client);
      client.once("end", () => {
        open.delete(client);
        const at = idle.findIndex((item) => item.client === client);
        if (at >= 0) clearTimeout(idle.splice(at, 1)[0]?.timer);
        wake();
      });
      return client;
    } finally {
      connecting--;
      wake();
    }
  }
  async function put(client: Client, used: boolean) {
    const clean = !closed && (!used || (await reset(client)));
    if (!open.has(client)) return;
    if (closed || !clean) return track(end(client));
    idle.push({ client, timer: setTimeout(() => track(end(client)), IDLE_MS) });
    wake();
  }

  return {
    /**
     * Lends a client to `work`, and ends what it is running when `signal` aborts. `used` says that
     * `work` ran someone's own SQL, which can leave settings, locks and an open transaction behind.
     */
    async use<A>(signal: AbortSignal, used: boolean, work: (client: Client) => Promise<A>) {
      const client = await take(signal);
      const settled = Promise.withResolvers<void>();
      let stopped = false;
      const abort = () => {
        stopped = true;
        track(stop(client, settled.promise));
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        return await work(client);
      } finally {
        signal.removeEventListener("abort", abort);
        settled.resolve();
        // Nobody waits for the cleaning.
        if (!stopped) void put(client, used);
      }
    },
    async close() {
      closed = true;
      for (const { client, timer } of idle.splice(0)) {
        clearTimeout(timer);
        track(end(client));
      }
      await Promise.all(ending);
    },
  };
}
