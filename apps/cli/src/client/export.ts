import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type Reply, RunnelError } from "../protocol.ts";
import { missing } from "../shared/files.ts";
import { call } from "./connect.ts";

export const exportDocuments = (path: string, input: unknown) =>
  save(
    path,
    () => call("find", input),
    ({ documents, ...summary }) => ({ summary, items: { documents } })
  );

export const exportRows = (path: string, input: unknown) =>
  save(
    path,
    () => call("query", input),
    ({ columns, rows, ...summary }) => {
      const names = unique(columns.map(({ name }) => name));
      const objects = rows.map((row) =>
        Object.fromEntries(names.map((name, i) => [name, row[i] ?? null]))
      );
      return {
        summary: { ...summary, columns: columns.map(({ type }, i) => ({ name: names[i], type })) },
        items: { rows: objects },
      };
    }
  );

/** An object can't hold two columns of the same name, so later ones become `id_2`, `id_3`, … */
function unique(names: readonly string[]) {
  const taken = new Set(names);
  const seen = new Set<string>();
  return names.map((name) => {
    let free = name;
    for (let n = 2; seen.has(free); n++) if (!taken.has(`${name}_${n}`)) free = `${name}_${n}`;
    taken.add(free);
    seen.add(free);
    return free;
  });
}

/** Writes what `ask` returns to a new file, all of it or nothing. */
async function save<T>(
  path: string,
  ask: () => Promise<Reply<T>>,
  split: (data: T) => { summary: object; items: Record<string, readonly unknown[]> }
) {
  if (path === "-" || /(?:[\\/]|(?:^|[\\/])\.{1,2})$/.test(path))
    throw new RunnelError("InputInvalid");
  try {
    const dir = await realpath(dirname(resolve(path)));
    const output = join(dir, basename(path));
    if (
      await lstat(output).catch((error) => {
        if (!missing(error)) throw error;
      })
    )
      throw new RunnelError("OutputExists");
    const temp = join(dir, `.runnel-${crypto.randomUUID()}.tmp`);
    const file = await open(temp, "wx", 0o600);
    try {
      const result = await ask();
      if (!result.ok) return result;
      const { summary, items } = split(result.data);
      const [[kind, list]] = Object.entries(items) as [[string, readonly unknown[]]];
      const contents = `${JSON.stringify(list)}\n`;
      await file.writeFile(contents);
      await file.sync();
      await file.close();
      // link is the commit point. A racing writer wins without either file being replaced.
      await link(temp, output);
      return {
        ok: true as const,
        data: {
          ...summary,
          output,
          [kind]: list.length,
          bytes: Buffer.byteLength(contents),
        },
      };
    } finally {
      await file.close().catch(() => {});
      await unlink(temp).catch(() => {});
    }
  } catch (error) {
    if (error instanceof RunnelError) throw error;
    throw new RunnelError(
      (error as NodeJS.ErrnoException).code === "EEXIST" ? "OutputExists" : "OutputUnavailable"
    );
  }
}
