import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { expect } from "@playwright/test";
import { screenshots, uiFixture } from "./ui-fixture.mjs";

const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const themes = ["dark", "light"];
const shots = process.env.RUNNEL_UI_SCREENSHOT;
const shot = (name) => shots.replace(/\.png$/, `-${name}.png`);
const secretPattern = /browser-value|mongodb:|synthetic:/;

test("setup and browse in Chromium", async (t) => {
  const start = performance.now();
  const fixture = await uiFixture(t);
  try {
    await check(fixture, start);
  } catch (error) {
    if (shots) await fixture.page.screenshot({ path: shot("failure") }).catch(() => {});
    throw error;
  }
});

async function check({ h, mongo, browser, page, url, link }, start) {
  const { origin } = new URL(url);
  const context = page.context();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  page.setDefaultTimeout(6000);
  const errors = [];
  const requests = [];
  const responses = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  context.on("request", (request) => requests.push(request.url()));
  page.on("response", (response) => {
    if (response.url().includes("/api/")) responses.push(response.text().catch(() => ""));
  });
  const role = (type, name, root = page) => root.getByRole(type, { name, exact: true });
  const label = (name) => page.getByLabel(name, { exact: true });
  const button = (name, root) => role("button", name, root);
  const click = (name, root) => button(name, root).click();
  const text = (value) => page.getByText(value, { exact: true }).first().waitFor();
  const heading = (name) => role("heading", name).waitFor();
  const navigate = async (name) => {
    await role("link", name).first().click();
    await heading(name);
  };
  const dialog = page.getByRole("dialog");
  const action = async (name, item) => {
    await click(`Actions for ${name}`);
    await role("menuitem", item).click();
  };
  const confirm = async (name) => {
    await click(name, dialog);
    await dialog.waitFor({ state: "detached" });
  };
  async function capture(name, open) {
    assert(!secretPattern.test((await page.content()) + page.url()));
    assert.deepEqual(await context.cookies(), []);
    assert(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
    if (!shots) return;
    for (const size of name === "navigation" ? [phone] : [desktop, phone]) {
      await page.setViewportSize(size);
      const images = await screenshots(page, open);
      for (const theme of themes)
        writeFileSync(shot(`${name}-${theme}-${size.width}`), images[theme]);
    }
    await page.setViewportSize(desktop);
  }
  async function noSideScroll() {
    for (const width of [1440, 1280, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Overflow at ${width}`
      );
    }
    await page.setViewportSize(desktop);
  }
  const evidence = {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    browser: browser.version(),
    samples: [],
  };
  async function sample(stage) {
    const { pid, rssBytes } = await h.ok("server", "status");
    evidence.samples.push({ stage, pid, rssBytes, elapsedMs: performance.now() - start });
  }
  const load = performance.now();
  evidence.startupMs = load - start;
  await page.goto(url);
  await heading("Connections");
  evidence.firstPageMs = performance.now() - load;
  assert.equal(new URL(page.url()).hash, "");
  await text("No connections");
  await capture("connections-empty");
  assert.equal(mongo.commands.length, 0);
  await sample("paired");

  await page.reload();
  await heading("Open a new link");
  const expired = await browser.newPage();
  await expired.clock.install();
  await expired.goto(origin);
  await role("heading", "Open a new link", expired).waitFor();
  await expired.goto(await link());
  await role("heading", "Connections", expired).waitFor();
  await expired.clock.fastForward(16 * 60000);
  await role("heading", "Open a new link", expired).waitFor();
  await expired.close();
  await page.goto(await link());
  await heading("Connections");
  await navigate("Settings");
  await text(/^\d+ MB$/);
  for (const [name, value] of [
    ["Stop server when idle for", "15"],
    ["History size", "200"],
  ]) {
    const field = label(name);
    await field.fill(value);
    await field.press("Enter");
    await text("Saved");
  }
  for (const theme of ["Dark", "System"]) {
    const saved = page.waitForResponse("**/api/settings/set");
    await page.getByText(theme, { exact: true }).click();
    assert((await (await saved).json()).ok);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());
  }
  assert.equal((await h.ok("settings", "get")).theme, "system");
  const connections = role("link", "Connections").first();
  await connections.press("Enter");
  await heading("Connections");
  await expect(connections).toBeFocused();
  await expect(connections).toHaveAttribute("aria-current", "page");

  await navigate("Add connection");
  await label("New environment name").fill("work");
  const secret = label("Connection string");
  await secret.fill(`${mongo.uri}&appName=private-browser-value`);
  await expect(secret).toHaveAttribute("type", "password");
  await expect(label("Name")).toHaveValue("local");
  await label("Name").fill("atlas");
  await capture("add-connection");
  await click("Save");
  await heading("atlas");
  for (const value of ["OK", "accounts", "reports"]) await text(value);
  await expect(secret).toHaveCount(0);
  await sample("save-and-test");
  assert(!secretPattern.test(readFileSync(h.file("catalog.json"), "utf8")));

  await navigate("Connections");
  await navigate("Add connection");
  await expect(role("radio", "work")).toBeChecked();
  await secret.fill(mongo.uri.replace("//", "//synthetic:second-browser-value@"));
  await label("Name").fill("denied");
  await click("Save");
  await heading("denied");
  await text("Failed");
  await text("AuthenticationFailed");
  await capture("connection-failed");
  await navigate("Connections");
  const tested = page.waitForResponse("**/api/connection/test");
  await action("atlas", "Test");
  assert((await (await tested).json()).ok);
  await page.getByRole("row", { name: /atlas/ }).getByText("OK").waitFor();
  await navigate("atlas");
  await click("Replace credential");
  const replacement = `${mongo.uri}&appName=replacement-browser-value`;
  await secret.fill(replacement);
  await confirm("Replace");
  await text("Credential replaced");
  const vault = () => Object.values(JSON.parse(readFileSync(h.file("keyring.json"))));
  assert(vault().includes(replacement) && vault().length === 2);
  await click("Test");
  await text("OK");
  await click("Rename");
  await label("Name").fill("atlas-main");
  await confirm("Rename");
  await heading("atlas-main");
  assert.equal(new URL(page.url()).hash, "#/c/work/atlas-main");
  await capture("connection");
  for (const [name, button] of [
    ["rename", "Rename"],
    ["remove", "Remove"],
    ["replace", "Replace credential"],
  ])
    await capture(`dialog-${name}`, async () => {
      await click(button);
      await dialog.waitFor();
    });

  // Drop the reply after the commit. The UI must read back the change without replay.
  await navigate("Connections");
  const rename = async (from, to) => {
    await action(`environment ${from}`, "Rename environment");
    await label("Name").fill(to);
    await click("Rename", dialog);
  };
  let calls = 0;
  const route = "**/api/environment/rename";
  await page.route(route, async (request) => {
    calls++;
    await request.fetch({ maxRetries: 0 });
    await request.abort("failed");
  });
  await rename("work", "office");
  await dialog.getByText(/No response from the server/).waitFor();
  await confirm("Cancel");
  await button("Actions for environment office").waitFor();
  await page.unroute(route);
  assert.equal(calls, 1);
  assert.equal(errors.length, 1);
  assert.match(errors.shift(), /net::ERR_FAILED/);
  await rename("office", "work");
  await button("Actions for environment work").waitFor();
  await page.keyboard.press("Tab");
  const row = role("link", "atlas-main");
  await row.focus();
  assert.deepEqual(
    await row.evaluate((el) => {
      const ring = getComputedStyle(el, "::after");
      return [el.matches(":focus-visible"), ring.outlineStyle, ring.outlineWidth];
    }),
    [true, "solid", "2px"]
  );
  await row.blur();
  await capture("connections");
  await capture("menu", () => click("Actions for atlas-main"));
  await noSideScroll();

  const target = ["-e", "work", "-d", "accounts"];
  await h.ok("aggregate", "customers", "--pipeline", "[]", ...target, "-c", "atlas-main");
  await h.error("DatabaseNotFound", "count", "customers", ...target, "-c", "denied");
  await navigate("Activity");
  await text("aggregate");
  await text("DatabaseNotFound");
  await capture("activity");
  await noSideScroll();

  await navigate("Browse");
  for (const [field, value] of [
    ["Connection", "work / atlas-main"],
    ["Database", "accounts"],
  ]) {
    await page.getByRole("button", { name: field }).click();
    await role("option", value).click();
  }
  const collection = (name) => click(name, role("navigation", "Collections"));
  const items = role("list", "Documents").getByRole("listitem");
  const first = items.first();
  const pre = first.locator("pre");
  async function copy() {
    await first.hover();
    await click("Copy document", first);
    await button("Copied", first).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied, await pre.textContent());
  }
  await collection("customers");
  await text("1–20");
  const truncated = "Truncated at 20 documents";
  await text(truncated);
  await expect(items).toHaveCount(20);
  await expect(pre).toContainText('"$oid"');
  await click("Next page");
  await text("21–30");
  await expect(items).toHaveCount(10);
  await expect(button("Next page")).toBeDisabled();
  await click("Previous page");
  await text("1–20");
  await label("Filter").fill('{"plan":"pro"}');
  await label("Filter").press("Enter");
  await text("1–15");
  await expect(items).toHaveCount(15);
  assert((await items.allTextContents()).every((doc) => doc.includes('"plan": "pro"')));
  await expect(pre).toContainText('"seats": 1,');
  await expect(pre).toContainText('"createdAt": { "$date": "2026-01-01T00:00:00Z" }');
  await expect(page.getByText(truncated)).toHaveCount(0);
  await capture("browse");
  await noSideScroll();
  await copy();
  await role("radio", "Count").check({ force: true });
  await text("15");
  await capture("browse-count");
  await collection("attachments");
  await text("Truncated at 512 KiB");
  await expect(items).toHaveCount(0);
  await click("Next page");
  await text("2–2");
  await expect(pre).toContainText('"_id": "small"');
  assert.match(await pre.textContent(), /^ {52}"leaf": "deep-end"$/m);
  assert.equal(
    await pre.locator("span", { hasText: "-body-end" }).textContent(),
    `"${"abcdefghij".repeat(20)}-body-end"`
  );
  await capture("browse-long-document");
  await page.setViewportSize(phone);
  await page.evaluate(() => document.fonts.ready);
  for (const colorScheme of themes) {
    await page.emulateMedia({ colorScheme });
    assert(
      await pre.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const panel = el.closest("section").getBoundingClientRect();
        return (
          el.scrollWidth <= el.clientWidth &&
          panel.left <= box.left &&
          box.right <= panel.right &&
          document.documentElement.scrollWidth <= innerWidth
        );
      })
    );
  }
  await copy();
  await page.setViewportSize(desktop);
  await click("Previous page");
  await text("Truncated at 512 KiB");
  await expect(button("Previous page")).toBeDisabled();
  await collection("invoices");
  await text("1–1");
  const invoiceText = await pre.textContent();
  for (const line of [
    '"_id": { "$oid": "65a1f00000000000000000ff" },',
    String.raw`"note": "Quoted \"text\", a \\ backslash and <b>not markup</b>",`,
    '"total": { "$numberDecimal": "1499.99" },',
    '"ledger": { "$numberLong": "9007199254740993" },',
    '"ratio": 0.25,',
    '"paid": true,',
    '"voidedAt": null,',
    '"$binary": {',
    '"qty": 3,',
    '"tags": []',
    '"meta": {}',
  ])
    assert(invoiceText.includes(line), `${line} missing from ${invoiceText}`);
  await expect(pre.locator(":not(span), span *")).toHaveCount(0);
  for (const colorScheme of themes) {
    await page.emulateMedia({ colorScheme });
    const palette = await pre.evaluate((el) => {
      const luminance = (css) => {
        const [r, g, b] = css.match(/[\d.]+/g).map((value) => {
          const c = Number(value) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let panel = el;
      while (getComputedStyle(panel).backgroundColor === "rgba(0, 0, 0, 0)")
        panel = panel.parentElement;
      const background = luminance(getComputedStyle(panel).backgroundColor);
      const colors = {};
      let minimum = Infinity;
      for (const span of [el, ...el.children]) {
        const color = getComputedStyle(span).color;
        colors[span === el ? "plain" : span.textContent] = color;
        const ink = luminance(color);
        minimum = Math.min(
          minimum,
          (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05)
        );
      }
      return { colors, minimum };
    });
    const { colors, minimum } = palette;
    const tokens = ['"number"', '"$oid"', '"INV-0001"', "0.25", "plain"];
    assert(tokens.every((token) => colors[token]));
    assert.equal(new Set(tokens.map((token) => colors[token])).size, 5);
    assert.equal(colors.true, colors["0.25"]);
    assert.equal(colors.null, colors["0.25"]);
    assert(minimum >= 4.5, `${colorScheme} code contrast ${minimum}`);
  }
  await capture("browse-highlighting");
  await copy();
  await sample("browse");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("html")).toHaveCSS("--rn-motion", "0");
  const sidebar = page.locator("aside#sidebar");
  const main = page.locator("main");
  const width = async (el) => Math.round((await el.boundingBox()).width);
  const before = await width(main);
  await button("Collapse sidebar").press("Enter");
  const expand = button("Expand sidebar");
  await expect(expand).toBeFocused();
  await expect.poll(() => width(sidebar)).toBe(49);
  assert.equal(await width(main), before + 224 - 49);
  const rail = role("navigation", "Main", sidebar);
  for (const name of ["Connections", "Browse", "Activity", "Settings"])
    assert.equal(await width(role("link", name, rail)), 32);
  await capture("browse-collapsed");
  await role("link", "Activity", rail).press("Enter");
  await heading("Activity");
  await noSideScroll();
  const drawer = async () => {
    await click("Open navigation");
    await role("link", "Browse", dialog).waitFor();
  };
  await page.setViewportSize(phone);
  await expect(expand).toBeHidden();
  await drawer();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.setViewportSize(desktop);
  await expand.press("Space");
  await expect.poll(() => width(sidebar)).toBe(224);
  assert((await width(role("link", "Activity", rail))) > 32);
  await navigate("Settings");
  await expect(label("Stop server when idle for")).toHaveValue("15");
  await expect(label("History size")).toHaveValue("200");
  await h.ok("settings", "set", "--history-limit", "500");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(label("History size")).toHaveValue("500");
  await capture("settings");
  await capture("navigation", drawer);
  await noSideScroll();
  await navigate("Connections");
  await action("denied", "Remove");
  await confirm("Remove");
  await expect(role("link", "denied")).toHaveCount(0);
  await navigate("atlas-main");
  await click("Remove");
  await confirm("Remove");
  await heading("Connections");
  await text("No connections");
  assert.deepEqual(vault(), []);
  await navigate("Settings");
  const shutdown = performance.now();
  await click("Stop server");
  await expect(button("Cancel")).toBeFocused();
  await click("Stop");
  await heading("Server stopped");
  evidence.managerShutdownMs = performance.now() - shutdown;
  await capture("server-stopped");
  await assert.rejects(fetch(origin));
  assert.deepEqual(errors, []);
  assert(requests.every((request) => new URL(request).origin === origin));
  assert(!secretPattern.test(requests.join("") + (await Promise.all(responses)).join("")));
  if (process.env.RUNNEL_UI_EVIDENCE)
    writeFileSync(process.env.RUNNEL_UI_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
}
