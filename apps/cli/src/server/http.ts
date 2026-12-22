import { hash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ERRORS, type ErrorCode, type OperationName, type Settings } from "../protocol.ts";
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

const LINK_MS = 5 * 60000;
/** A visible tab asks more often than this, so it outlives even the shortest idle timeout. */
const TAB_MS = 15000;

export async function startHttp(dispatch: Dispatch, theme: () => Promise<Settings["theme"]>) {
  const files = await assets();
  const links = new Map<string, number>();
  /** A paired browser stays paired until the server stops. */
  const sessions = new Set<string>();
  let seen = 0;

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
      // The theme is set before the first paint, so nothing flashes.
      const content = asset.type.startsWith("text/html")
        ? asset.body.toString().replace("<html", `<html data-theme="${await theme()}"`)
        : asset.body;
      res.writeHead(200, { ...headers, "Content-Type": asset.type });
      res.end(content);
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
      if ((links.get(key) ?? 0) <= Date.now()) return fail(res, 401, "Unauthorized");
      links.delete(key);
      const value = token();
      sessions.add(digest(value));
      seen = Date.now();
      return json(res, 200, { ok: true, data: { token: value } });
    }
    const auth = header("authorization");
    if (
      typeof auth !== "string" ||
      !auth.startsWith("Bearer ") ||
      !sessions.has(digest(auth.slice(7)))
    )
      return fail(res, 401, "Unauthorized");
    seen = Date.now();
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
      const first = links.keys().next().value;
      if (first && links.size >= 8) links.delete(first);
      links.set(digest(code), Date.now() + LINK_MS);
      return `${origin}/#pair=${code}`;
    },
    activeUntil: () => Math.max(seen + TAB_MS, ...links.values()),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Give the last replies time to leave. A stalled browser must not hold up the next server.
        setTimeout(() => server.closeAllConnections(), 250);
      }),
  };
}
