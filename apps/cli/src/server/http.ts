import { hash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ERRORS, type ErrorCode, type OperationName } from "../protocol.ts";
import type { Dispatch } from "./socket.ts";

const headers = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
async function assets() {
  const root = fileURLToPath(new URL("./ui/", import.meta.url));
  const files = new Map<string, { type: string; body: Buffer }>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const type = mime[extname(entry.name)];
    if (!type || !entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(`/${relative(root, path).split(sep).join("/")}`, {
      body: await readFile(path),
      type,
    });
  }
  return files;
}

function json(res: ServerResponse, status: number, value: unknown) {
  const text = JSON.stringify(value);
  res.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  res.end(text);
}
function fail(res: ServerResponse, status: number, code: ErrorCode) {
  json(res, status, { ok: false, error: { code, message: ERRORS[code] } });
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 65536) throw new Error();
    chunks.push(chunk);
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  ) as unknown;
}
const token = () => randomBytes(32).toString("hex");
const digest = (value: string) => hash("sha256", value);

export async function startHttp(dispatch: Dispatch) {
  const files = await assets();
  const pairing = new Map<string, number>();
  const sessions = new Map<string, number>();

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = req.url ?? "";
    const header = (name: string) =>
      req.headersDistinct[name]?.length === 1 ? req.headers[name] : undefined;
    if (
      req.rawHeaders.length > 64 ||
      header("host") !== host ||
      req.headersDistinct["sec-fetch-site"]?.includes("cross-site")
    )
      return fail(res, 403, "Forbidden");
    if (req.method === "GET") {
      const asset = files.get(path === "/" ? "/index.html" : path);
      if (!asset) return fail(res, 404, "Forbidden");
      res.writeHead(200, { ...headers, "Content-Type": asset.type });
      res.end(asset.body);
      return;
    }
    if (
      req.method !== "POST" ||
      header("origin") !== origin ||
      header("content-type") !== "application/json" ||
      req.headers["content-encoding"] !== undefined ||
      !path.startsWith("/api/")
    )
      return fail(res, 403, "Forbidden");
    if (Number(req.headers["content-length"]) > 65536) return fail(res, 413, "InputTooLarge");
    const input = await body(req).catch(() => undefined);
    if (input === undefined) return fail(res, 400, "InputInvalid");
    const now = Date.now();
    for (const [key, expires] of sessions) if (expires <= now) sessions.delete(key);
    if (path === "/api/session") {
      if (
        !input ||
        typeof input !== "object" ||
        !("code" in input) ||
        typeof input.code !== "string" ||
        Object.keys(input).length !== 1
      )
        return fail(res, 400, "InputInvalid");
      const key = digest(input.code);
      if ((pairing.get(key) ?? 0) <= now || sessions.size >= 8)
        return fail(res, 401, "Unauthorized");
      pairing.delete(key);
      const value = token(),
        expiresAt = now + 15 * 60000;
      sessions.set(digest(value), expiresAt);
      return json(res, 200, { ok: true, data: { token: value, expiresAt } });
    }
    const auth = header("authorization");
    if (
      typeof auth !== "string" ||
      !auth.startsWith("Bearer ") ||
      !sessions.has(digest(auth.slice(7)))
    )
      return fail(res, 401, "Unauthorized");
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    if (res.destroyed) return;
    const operation = path.slice(5).replaceAll("/", " ") as OperationName;
    const reply = await dispatch("browser", operation, input, controller.signal);
    json(res, !reply.ok && reply.error.code === "Forbidden" ? 403 : 200, reply);
  }

  const server = createServer(
    { maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 10000, keepAliveTimeout: 1000 },
    (req, res) => {
      void handle(req, res).catch(() => fail(res, 500, "InternalError"));
    }
  );
  // A count limit in Node silently drops headers, including duplicates of security checks.
  server.maxHeadersCount = 0;
  server.maxConnections = 32;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = `http://${host}`;
  return {
    link() {
      const code = token();
      const first = pairing.keys().next().value;
      if (first && pairing.size >= 8) pairing.delete(first);
      pairing.set(digest(code), Date.now() + 60000);
      return `${origin}/#pair=${code}`;
    },
    activeUntil: () => Math.max(0, ...sessions.values(), ...pairing.values()),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Give the last replies time to leave. A stalled browser must not hold up the next server.
        setTimeout(() => server.closeAllConnections(), 250);
      }),
  };
}
