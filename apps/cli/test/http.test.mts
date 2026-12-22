import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { createConnection } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { harness, post } from "./harness.mts";

test("loopback assets and API enforce origin, host, headers, size, token and operation boundaries", async (t) => {
  const h = harness(t);
  const { origin, code, token, api } = await h.pair();
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const index = await fetch(origin);
  assert.equal(index.status, 200);
  assert.match(
    index.headers.get("content-security-policy") ?? "",
    /default-src 'none'.*frame-ancestors 'none'/
  );
  assert.equal(index.headers.get("x-frame-options"), "DENY");
  assert.equal(index.headers.get("referrer-policy"), "no-referrer");
  assert.equal(index.headers.get("cache-control"), "no-store");
  assert(!index.headers.has("access-control-allow-origin"));
  const html = await index.text();
  assert(!html.includes(token) && !html.includes(code));
  const asset = html.match(/src="([^"]+\.js)"/)?.[1];
  assert(asset);
  assert.equal((await fetch(new URL(asset, origin))).status, 200);
  assert.equal((await fetch(`${origin}/server.js`)).status, 404);
  assert.equal((await fetch(`${origin}/api/overview`)).status, 404);
  assert.equal((await post(origin, "session", { code })).status, 401);
  assert.equal((await post(origin, "overview", {})).status, 401);
  assert.equal((await post(origin, "overview", {}, code)).status, 401);
  for (const headers of [
    { origin: "https://example.org" },
    { origin: "" },
    { "content-type": "text/plain" },
    { "sec-fetch-site": "cross-site" },
    { "content-encoding": "gzip" },
  ]) {
    assert.equal((await post(origin, "overview", {}, token, headers)).status, 403);
  }
  for (const headers of [
    { host: "localhost" },
    { Origin: [origin, origin] },
    { "x-limit": "a".repeat(17000) },
    Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`x-${i}`, i])),
  ]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      request(
        `${origin}/api/overview`,
        {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            ...headers,
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      )
        .on("error", reject)
        .end("{}");
    });
    assert(status === 403 || status === 431);
  }
  assert.equal((await post(origin, "find", { filter: "a".repeat(65536) }, token)).status, 413);
  for (const op of [
    "connection list",
    "config list",
    "server status",
    "server stop",
    "describe",
    "aggregate",
    "run",
    "ui",
    "__proto__",
    "constructor",
  ]) {
    const response = await post(origin, op, {}, token);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, "Forbidden");
  }
  const invalid = await post(origin, "config set", { theme: "dark", unexpected: true }, token);
  assert.equal(invalid.status, 200);
  assert.equal((await invalid.json()).error.code, "InputInvalid");
  assert.equal((await api("collections")).error.code, "EnvironmentRequired");
  assert.deepEqual((await api("history")).data, { entries: [] });
  assert.equal((await api("overview")).data.version, (await h.run("--version")).stdout);
});

test("links work once, and every session lasts until the server stops", async (t) => {
  const h = harness(t);
  const { origin, code } = await h.link();
  const results = await Promise.all([
    post(origin, "session", { code }),
    post(origin, "session", { code }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  // Two links open at once, then more browsers than there can be open links.
  const [a, b] = [await h.link(), await h.link()];
  for (const { code } of [b, a])
    assert.equal((await post(origin, "session", { code })).status, 200);
  const sessions = [];
  for (let i = 0; i < 10; i++) sessions.push(await h.pair());
  for (const { api } of sessions) assert((await api("overview")).ok);
  const dropped = await h.link();
  for (let i = 0; i < 8; i++) await h.link();
  assert.equal((await post(origin, "session", { code: dropped.code })).status, 401);
});

test("the page arrives with the stored theme", async (t) => {
  const h = harness(t);
  const { origin } = await h.link();
  const page = async () => (await fetch(origin)).text();
  assert.match(await page(), /<html data-theme="system"/);
  await h.ok("config", "set", "theme", "dark");
  assert.match(await page(), /<html data-theme="dark"/);
});

test("a browser that keeps asking keeps the server awake", async (t) => {
  const h = harness(t);
  const { api } = await h.pair();
  const { pid } = h.record();
  await h.ok("config", "set", "idle-timeout", "1ms");
  for (let i = 0; i < 3; i++) {
    await delay(1000);
    assert((await api("overview")).ok);
  }
  assert.equal(h.record().pid, pid);
});

test("server stop promptly closes idle and stalled browser sockets", {
  timeout: 4000,
}, async (t) => {
  const h = harness(t);
  const { origin } = await h.pair();
  const { host, port } = new URL(origin);
  const socket = createConnection(Number(port), "127.0.0.1");
  const stalled = createConnection(Number(port), "127.0.0.1");
  t.after(() => {
    socket.destroy();
    stalled.destroy();
  });
  stalled.write("GET / HTTP/1.1\r\n");
  socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: keep-alive\r\n\r\n`);
  const [chunk] = await once(socket, "data");
  assert.match(chunk.toString(), /connection: keep-alive/i);
  assert(!socket.destroyed);
  const closed = Promise.all([once(socket, "close"), once(stalled.resume(), "close")]);
  assert.deepEqual(await h.ok("server", "stop"), { stopped: true });
  await closed;
  assert.deepEqual(await h.ok("server", "status"), { running: false });
});
