import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { RunnelError } from "../protocol.ts";
import { missing } from "../shared/files.ts";
import { call } from "./connect.ts";

export async function exportDocuments(path: string, input: unknown) {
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
      const result = await call("find", input);
      if (!result.ok) return result;
      const { documents, ...summary } = result.data;
      const contents = `${JSON.stringify(documents)}\n`;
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
          documents: documents.length,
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
