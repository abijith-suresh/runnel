// Serves the built site and loads it in Chromium in both themes at desktop and phone
// width. Fails on any request that leaves the local server, horizontal overflow, a
// command clipped inside its box, or content the scroll reveals leave hidden, and writes
// full-page screenshots to the directory given (default: test-results). It also
// checks that reduced motion and a browser without JavaScript show every section at once.
//
//   npm run build -w @runnel/site && npm run page-check -w @runnel/site
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openChromium } from "../../../scripts/chromium.mjs";

const site = resolve(fileURLToPath(import.meta.url), "../..");
const dist = join(site, "dist");
const out = resolve(site, process.argv[2] ?? "test-results");
mkdirSync(out, { recursive: true });

const types = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
const server = createServer(async (request, response) => {
  const path = normalize(new URL(request.url ?? "/", "http://x").pathname);
  const file = join(dist, path === "/" ? "index.html" : path);
  try {
    const body = await readFile(file);
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(0, "127.0.0.1");
await new Promise((ready) => server.once("listening", ready));
const origin = `http://127.0.0.1:${server.address().port}`;

// Opacity of every scroll-reveal and hero-entrance element, for the ones not fully shown.
const hidden = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-reveal], .enter")]
      .filter((element) => getComputedStyle(element).opacity !== "1")
      .map((element) => element.textContent?.trim().slice(0, 40) || element.tagName)
  );

const browser = await openChromium();
try {
  // Reduced motion and no JavaScript: everything is visible on the first frame, no scrolling.
  for (const [name, options] of [
    ["reduced motion", { reducedMotion: "reduce" }],
    ["no JavaScript", { javaScriptEnabled: false }],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...options });
    await page.goto(`${origin}/`, { waitUntil: "load" });
    // Only the CSS hero entrance may still be playing; let it finish.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    assert.deepEqual(await hidden(page), [], `${name}: content hidden`);
    await page.close();
  }

  for (const colorScheme of ["dark", "light"])
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      const outside = [];
      const missing = [];
      page.on("request", (r) => !r.url().startsWith(origin) && outside.push(r.url()));
      page.on("response", (r) => r.status() >= 400 && missing.push(r.url()));
      await page.goto(`${origin}/`, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(700); // let the hero entrance settle
      assert.deepEqual(outside, [], `${colorScheme} ${width}: requests left the site`);
      assert.deepEqual(missing, [], `${colorScheme} ${width}: missing assets`);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      assert.equal(overflow, false, `${colorScheme} ${width}: horizontal overflow`);
      // Commands must wrap or fit, never clip or scroll inside their boxes.
      const clipped = await page.evaluate(() =>
        [...document.querySelectorAll("pre, code")]
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => element.textContent?.trim().slice(0, 40))
      );
      assert.deepEqual(clipped, [], `${colorScheme} ${width}: clipped commands`);
      // Scroll the whole page so every section reveals the way a reader would see it, wait
      // for the reveals to finish, and fail if any content is still hidden.
      await page.evaluate(async () => {
        const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
        for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight / 2) {
          scrollTo(0, y);
          await frame();
          await frame();
        }
        scrollTo(0, 0);
        await Promise.all(document.getAnimations().map((animation) => animation.finished));
      });
      assert.deepEqual(
        await hidden(page),
        [],
        `${colorScheme} ${width}: reveals left content hidden`
      );
      // Load the lazy screenshots below the fold so the full-page capture shows them.
      await page.evaluate(() =>
        Promise.all(
          [...document.images].map((image) => {
            image.loading = "eager";
            return image.decode().catch(() => {});
          })
        )
      );
      const path = join(out, `site-${colorScheme}-${width}.png`);
      await page.screenshot({ path, fullPage: true });
      process.stdout.write(`${path}\n`);
      await page.close();
    }
} finally {
  await browser.close();
  server.close();
}
