#!/usr/bin/env node
import { RunnelError } from "../protocol.ts";
import { execute, Usage } from "./commands.ts";

for (const stream of [process.stdout, process.stderr])
  stream.on("error", (error: NodeJS.ErrnoException) =>
    process.exit(error.code === "EPIPE" ? 0 : 1)
  );

// Exiting closes even a pending request socket, which cancels the operation.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

try {
  const result = await execute(process.argv.slice(2));
  if (typeof result === "string") process.stdout.write(`${result}\n`);
  else {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
    else if (result.warning) process.stderr.write(`${result.warning.message}\n`);
  }
} catch (error) {
  process.exitCode = 1;
  if (error instanceof Usage) process.stderr.write(`${error.message}\n`);
  else {
    const { code, message } =
      error instanceof RunnelError ? error : new RunnelError("InternalError");
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
  }
}
