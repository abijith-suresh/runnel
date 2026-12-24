import type { Socket } from "node:net";
import { LIMITS, RunnelError } from "../protocol.ts";

export function readFrame<T>(
  socket: Socket,
  parse: (text: string) => unknown = JSON.parse
): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    function data(chunk: Buffer) {
      length += chunk.length;
      const end = chunk.indexOf(10);
      if (length > LIMITS.messageBytes + 1 || (end !== -1 && end !== chunk.length - 1)) {
        socket.off("data", data);
        reject(new RunnelError(length > LIMITS.messageBytes ? "InputTooLarge" : "InputInvalid"));
        return;
      }
      chunks.push(chunk);
      if (end === -1) return;
      socket.off("data", data);
      try {
        resolve(
          parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as T
        );
      } catch {
        reject(new RunnelError("InputInvalid"));
      }
    }
    socket.on("data", data);
    socket.on("error", reject);
    socket.once("close", () => reject(new RunnelError("OutcomeUnknown")));
  });
}
