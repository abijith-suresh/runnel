import { LIMITS, RunnelError } from "../protocol.ts";
import { readText } from "../shared/files.ts";

export async function readInput(file: string) {
  try {
    if (file !== "-") return readText(file, LIMITS.messageBytes, "input");
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > LIMITS.messageBytes) throw new RunnelError("InputTooLarge");
      chunks.push(chunk);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch (error) {
    if (error instanceof RunnelError) throw error;
    throw new RunnelError("InputUnavailable");
  }
}

export async function prompt() {
  const { stdin, stderr } = process;
  if (!stdin.isTTY || !stderr.isTTY) throw new RunnelError("TerminalRequired");
  const { createInterface } = await import("node:readline");
  const { Writable } = await import("node:stream");
  // Readline owns raw mode. No redraw, including a paste or cursor movement, reaches the terminal.
  const reader = createInterface({
    input: stdin,
    output: new Writable({ write: (_chunk, _encoding, done) => done() }),
    terminal: true,
    historySize: 0,
  });
  let bytes = 0;
  try {
    return await new Promise<string>((resolve, reject) => {
      const cancel = () => reject(new RunnelError("PromptCancelled"));
      stdin.prependListener("data", (chunk: string | Buffer) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > LIMITS.uriBytes + 2) reject(new RunnelError("InputTooLarge"));
      });
      reader.once("SIGINT", () => process.exit(130));
      reader.once("close", cancel);
      reader.once("error", cancel);
      reader.question("", resolve);
      stderr.write("Connection string (hidden): ");
    });
  } finally {
    reader.close();
    stderr.write("\n");
  }
}
