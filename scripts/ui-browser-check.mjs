import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { expect } from "@playwright/test";
import { mongod } from "../apps/cli/test/mongod.mts";
import { postgres } from "../apps/cli/test/postgres.mts";
import { screenshots, uiFixture } from "./ui-fixture.mjs";

const desktop = { width: 1280, height: 800 };
const wide = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const themes = ["dark", "light"];
// CI keeps this folder after every run.
const results = "test-results";
const shot = (name) => `${results}/ui-installed-${name}.png`;
mkdirSync(results, { recursive: true });
const secretPattern = /browser-value|mongodb:|postgres:|synthetic:/;

test("setup and browse in Chromium", async (t) => {
  const start = performance.now();
  const fixture = await uiFixture(t);
  fixture.many = await mongod(t, {
    databases: ["admin", ...Array.from({ length: 15 }, (_, i) => `tenant-${i + 1}-production`)],
  });
  fixture.sql = await postgres(t, { password: "sql-browser-value" });
  try {
    await check(fixture, start);
  } catch (error) {
    await fixture.page.screenshot({ path: shot("failure") }).catch(() => {});
    throw error;
  }
});

async function check({ h, mongo, many, sql, browser, page, url, link }, start) {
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
  /** `sizes` leaves the widths a screen has nothing new to show at out. */
  async function capture(name, open, sizes = [desktop, phone]) {
    assert(!secretPattern.test((await page.content()) + page.url()));
    assert.deepEqual(await context.cookies(), []);
    assert.deepEqual(
      await page.evaluate(() => Object.keys({ ...localStorage, ...sessionStorage })),
      ["runnel-session"]
    );
    for (const size of sizes) {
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
  const { version } = await h.ok("server", "status");
  await text(`Runnel ${version}`);
  await capture("connections-empty");
  assert.equal(mongo.commands.length, 0);
  await sample("paired");

  // A session survives reloads and used links, is shared by tabs, and outlives newer ones.
  await page.reload();
  await heading("Connections");
  const tab = await context.newPage();
  for (const address of [origin, url]) {
    await tab.goto(address);
    await role("heading", "Connections", tab).waitFor();
  }
  await tab.close();
  const other = await browser.newPage();
  await other.goto(origin);
  await role("heading", "Open a new link", other).waitFor();
  await other.goto(await link());
  await role("heading", "Connections", other).waitFor();
  await page.reload();
  await heading("Connections");
  await other.reload();
  await role("heading", "Connections", other).waitFor();
  await other.close();
  await navigate("Settings");
  for (const [name, value, key, stored] of [
    ["Script time limit", "0", "script-timeout", "0"],
    ["Stop when idle", "15", "idle-timeout", "15m"],
    ["Commands to keep", "200", "history-limit", 200],
  ]) {
    const field = label(name);
    await field.fill(value);
    const saved = page.waitForResponse("**/api/config/set");
    await field.press("Enter");
    await saved;
    await text("Saved");
    assert.equal((await h.ok("config", "get", key))[key], stored);
  }
  await label("Commands to keep").fill("5");
  await label("Commands to keep").press("Enter");
  await text("Enter 10 to 1,000.");
  await label("Commands to keep").press("Escape");
  await expect(label("Commands to keep")).toHaveValue("200");
  const keep = role("switch", "Keep history");
  await keep.press("Space");
  await expect(label("Commands to keep")).toHaveCount(0);
  assert.equal((await h.ok("config", "get", "history")).history, false);
  await navigate("History");
  await text("History is off");
  await navigate("Settings");
  await keep.press("Space");
  await expect(label("Commands to keep")).toBeVisible();
  for (const theme of ["Dark", "System"]) {
    const saved = page.waitForResponse("**/api/config/set");
    await page.getByText(theme, { exact: true }).click();
    assert((await (await saved).json()).ok);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.toLowerCase());
  }
  assert.equal((await h.ok("config", "get", "theme")).theme, "system");
  const connections = role("link", "Connections").first();
  await connections.press("Enter");
  await heading("Connections");
  await expect(connections).toBeFocused();
  await expect(connections).toHaveAttribute("aria-current", "page");

  const add = () => button("Add connection").first().click();
  const secret = label("Connection string");
  const cells = (name) => page.getByRole("row", { name });
  await add();
  await click("Add", dialog);
  await dialog.getByText("Paste a connection string.").waitFor();
  await expect(label("Environment")).toBeFocused();
  await label("Environment").fill("work");
  await secret.fill("nothing useful");
  await dialog.getByText("That isn't a valid connection string.").waitFor();
  await secret.fill(`${mongo.uri}&appName=private-browser-value`);
  await expect(secret).toHaveAttribute("type", "password");
  // A password on its way in must not turn up in the readable name.
  for (const typed of ["//person:hunter2", "//person:hun/ter2@db", "//person:hun@ter2@db"]) {
    await secret.fill(`mongodb:${typed}`);
    await expect(label("Name")).toHaveValue("");
  }
  await secret.fill(`${mongo.uri}&appName=private-browser-value`);
  await expect(label("Name")).toHaveValue("local");
  await label("Name").fill("atlas");
  // Slow enough to see, and closing cancels it.
  const slow = "**/api/connection/add";
  await page.route(slow, () => {});
  await click("Add", dialog);
  await expect(button("Checking…", dialog)).toBeDisabled();
  await confirm("Cancel");
  await page.unroute(slow);
  await text("No connections");
  await add();
  await expect(secret).toHaveValue("");
  await label("Environment").fill("work");
  await secret.fill(`${mongo.uri}&appName=private-browser-value`);
  await label("Name").fill("atlas");
  await confirm("Add");
  await cells(/^atlas/)
    .getByText("accounts, reports")
    .last()
    .waitFor();
  await expect(secret).toHaveCount(0);
  await sample("add");
  assert(!secretPattern.test(readFileSync(h.file("catalog.json"), "utf8")));

  // A connection that can't be reached is only added when asked to.
  const denied = mongo.uri.replace("//", "//synthetic:second-browser-value@");
  const rejected = /rejected the username or password/;
  await add();
  // The only environment is filled in, and one field picks another or names a new one.
  const environment = role("combobox", "Environment");
  const choice = (name) => page.getByRole("option", { name });
  await expect(environment).toHaveValue("work");
  await expect(secret).toBeFocused();
  await environment.click();
  await expect(page.getByRole("option")).toHaveText(["work"]);
  await page.keyboard.type("staging");
  await expect(page.getByRole("option")).toHaveText(["New environmentstaging"]);
  await capture("add-environment");
  await choice(/New environment/).click();
  await expect(page.getByRole("option")).toHaveCount(0);
  await expect(environment).toHaveValue("staging");
  await environment.fill("w");
  await expect(page.getByRole("option")).toHaveText(["work", "New environmentw"]);
  await choice("work").click();
  await expect(environment).toHaveValue("work");
  await expect(page.getByRole("option")).toHaveCount(0);
  await secret.fill(denied);
  await label("Name").fill("atlas");
  await click("Add", dialog);
  await dialog.getByText("That name is already in use.").waitFor();
  await expect(label("Name")).toBeFocused();
  await label("Name").fill("denied");
  await click("Add", dialog);
  await dialog.getByText(rejected).waitFor();
  await expect(secret).toBeFocused();
  await expect(cells(/^denied/)).toHaveCount(0);
  await capture("add-connection");
  await confirm("Add without checking");
  await cells(/^denied/)
    .getByText(rejected)
    .last()
    .waitFor();

  // Added in a terminal. The open page notices, and checks them, by itself.
  const long = "customer-data-platform-production-replica";
  const members = [0, 1, 2].map((n) => `cluster0-shard-00-0${n}.x7k2p.mongodb.invalid:27017`);
  for (const [connection, uri] of [
    [long, many.uri],
    ["replica-set", `mongodb://${members.join(",")}/?replicaSet=atlas-0`],
  ])
    assert((await h.request("connection add", { env: "work", connection, uri, offline: true })).ok);
  await cells(new RegExp(long))
    .getByText(/^tenant-1-production.* and \d+ more$/)
    .last()
    .waitFor();
  await expect(cells(new RegExp(long))).not.toContainText("admin");
  const checks = () => requests.filter((request) => request.endsWith("/api/databases")).length;
  assert.equal(checks(), 4);
  for (const [name, item] of [
    ["rename", "Rename"],
    ["remove", "Remove"],
    ["replace", "Replace connection string"],
  ])
    await capture(`dialog-${name}`, async () => {
      await action(long, item);
      await dialog.waitFor();
    });
  await capture("dialog-remove-environment", async () => {
    await action("environment work", "Remove");
    await dialog.waitFor();
  });
  await action("atlas", "Replace connection string");
  const replacement = `${mongo.uri}&appName=replacement-browser-value`;
  await secret.fill(denied);
  await click("Replace", dialog);
  await dialog.getByText(rejected).waitFor();
  await secret.fill(replacement);
  await confirm("Replace");
  await text("Connection string replaced");
  const vault = () => Object.values(JSON.parse(readFileSync(h.file("keyring.json"))));
  assert(vault().includes(replacement) && vault().length === 4);
  // A dialog takes the focus and gives it back to what opened it, a menu included.
  await action("atlas", "Rename");
  await expect(label("Name")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button("Actions for atlas")).toBeFocused();
  await action("atlas", "Rename");
  await label("Name").fill("denied");
  await click("Rename", dialog);
  await dialog.getByText("That name is already in use.").waitFor();
  await label("Name").fill("atlas-main");
  await confirm("Rename");
  await role("link", "atlas-main").waitFor();

  // Drop the reply after the commit. The UI must read back the change without replay.
  const rename = async (from, to) => {
    await action(`environment ${from}`, "Rename");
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
  await dialog.getByText(/Runnel stopped before the result arrived/).waitFor();
  await confirm("Cancel");
  await button("Actions for environment office").waitFor();
  await page.unroute(route);
  assert.equal(calls, 1);
  assert.equal(errors.length, 1);
  assert.match(errors.shift(), /net::ERR_FAILED/);
  await rename("office", "work");
  await dialog.waitFor({ state: "detached" });
  await button("Actions for environment work").waitFor();
  // The row that opened it was rebuilt under its new name, so the page gets the focus.
  await expect(page.locator("main")).toBeFocused();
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
  await capture("menu", () => click("Actions for atlas-main"));
  await noSideScroll();

  await cells(/^replica-set/)
    .getByText("Can't reach the database.")
    .last()
    .waitFor({ timeout: 20000 });
  await expect(cells(/^replica-set/)).toContainText("and 2 more");
  const checked = checks();
  await navigate("Settings");
  await navigate("Connections");
  await expect(cells(/^denied/)).toContainText(rejected);
  assert.equal(checks(), checked);
  await capture("connections", undefined, [wide, desktop, { width: 768, height: 844 }, phone]);
  await noSideScroll();
  for (const name of [long, "replica-set"]) {
    await action(name, "Remove");
    await confirm("Remove");
    await expect(cells(new RegExp(`^${name}`))).toHaveCount(0);
  }
  await expect(page.locator("main")).toBeFocused();

  const target = ["-e", "work", "-d", "accounts"];
  await h.ok("aggregate", "customers", "--pipeline", "[]", ...target, "-c", "atlas-main");
  await h.error("AuthenticationFailed", "count", "customers", ...target, "-c", "denied");
  await navigate("History");
  await text("aggregate");
  await cells(/count/).getByText(rejected).waitFor();
  // It follows along, without moving what is already there.
  const row0 = await cells(/aggregate/).elementHandle();
  await h.ok("collections", ...target, "-c", "atlas-main");
  await cells(/collections/).waitFor({ timeout: 15000 });
  assert(await row0.evaluate((el) => el.isConnected));
  await capture("history", undefined, [wide, desktop, phone]);
  await noSideScroll();

  await navigate("Connections");
  await add();
  await secret.fill(sql.uri());
  await expect(label("Name")).toHaveValue("local");
  await confirm("Add");
  await cells(/^local/)
    .getByText("shop")
    .last()
    .waitFor();
  await action("local", "Replace connection string");
  await secret.fill(sql.uri("/shop", "other-browser-value"));
  await click("Replace", dialog);
  await dialog.getByText(rejected).waitFor();
  await secret.fill(sql.uri("/shop?sslmode=prefer"));
  await confirm("Replace");
  await role("link", "local").click();
  await heading("Browse");
  await text("This screen can't show Postgres tables yet. Use runnel query in a terminal.");
  await expect(page.getByRole("button", { name: "Database" })).toBeDisabled();
  await capture("browse-sql");
  await navigate("Connections");
  await action("local", "Remove");
  await confirm("Remove");
  await role("link", "denied").click();
  await heading("Browse");
  await page.getByRole("alert").getByText(rejected).waitFor();
  await capture("browse-failed");
  const address = (...place) => `#/browse/${place.join("/")}`;
  const at = (...place) => expect.poll(() => new URL(page.url()).hash).toBe(address(...place));
  await page.getByRole("button", { name: "Connection" }).click();
  await role("option", "work / atlas-main").click();
  await at("work", "atlas-main");
  await text("Choose a database.");
  await page.getByRole("button", { name: "Database" }).click();
  await role("option", "accounts").click();
  await at("work", "atlas-main", "accounts");
  const collection = (name) => role("link", name, role("navigation", "Collections")).click();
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
  await at("work", "atlas-main", "accounts", "customers");
  await text("1–20");
  await expect(items).toHaveCount(20);
  await expect(pre).toContainText('"$oid"');
  await capture("browse-page", undefined, [wide, desktop, phone]);
  await click("Count");
  await text("1–20 of 30");
  await expect(button("Count")).toHaveCount(0);
  await click("Next page");
  await text("21–30 of 30");
  await expect(items).toHaveCount(10);
  await expect(button("Next page")).toBeDisabled();
  await click("Previous page");
  await text("1–20 of 30");
  // The address is the place: reload, a new tab and back all keep it.
  await page.reload();
  await text("1–20");
  await expect(role("link", "customers")).toHaveAttribute("aria-current", "page");
  const second = await context.newPage();
  await second.goto(page.url());
  await second.getByText("1–20", { exact: true }).waitFor();
  await second.goto(`${origin}/${address("work", "atlas-main", "accounts", "nowhere")}`);
  await second.getByText("The collection does not exist.").waitFor();
  await second.goto(`${origin}/${address("work", "gone")}`);
  await second.getByText("There is no connection with that name in this environment.").waitFor();
  await second.close();
  await navigate("Settings");
  await page.goBack();
  await text("1–20");
  await label("Filter").fill("{");
  await label("Filter").press("Enter");
  await text("Enter a JSON object.");
  // Coming back to it says what is wrong; nothing is loading.
  await navigate("Settings");
  await page.goBack();
  await text("Enter a JSON object.");
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0);
  await label("Filter").fill('{"plan":"pro"}');
  await label("Filter").press("Enter");
  await text("1–15 of 15");
  await expect(items).toHaveCount(15);
  assert((await items.allTextContents()).every((doc) => doc.includes('"plan": "pro"')));
  await expect(pre).toContainText('"seats": 1,');
  await expect(pre).toContainText('"createdAt": { "$date": "2026-01-01T00:00:00Z" }');
  await navigate("Settings");
  await navigate("Browse");
  await text("1–15 of 15");
  await expect(label("Filter")).toHaveValue('{"plan":"pro"}');
  await capture("browse");
  await noSideScroll();
  await copy();
  await label("Filter").fill('{"plan":"none"}');
  await label("Filter").press("Enter");
  await text("No documents match this filter.");
  await collection("attachments");
  await expect(label("Filter")).toHaveValue("");
  await text("This document is too large to show.");
  await expect(items).toHaveCount(0);
  await capture("browse-too-large");
  await click("Next page");
  await text("2 of 2");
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
  await text("1 of 2");
  await expect(button("Previous page")).toBeDisabled();
  await collection("invoices");
  await text("1 of 1");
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
  for (const name of ["Connections", "Browse", "History", "Settings"])
    assert.equal(await width(role("link", name, rail)), 32);
  await capture("browse-collapsed");
  await role("link", "History", rail).press("Enter");
  await heading("History");
  await noSideScroll();
  const drawer = async () => {
    await click("Open navigation");
    await role("link", "Browse", dialog).waitFor();
    await dialog.getByText(`Runnel ${version}`).waitFor();
  };
  await page.setViewportSize(phone);
  await expect(expand).toBeHidden();
  await drawer();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.setViewportSize(desktop);
  await expand.press("Space");
  await expect.poll(() => width(sidebar)).toBe(224);
  assert((await width(role("link", "History", rail))) > 32);
  await navigate("Settings");
  await expect(label("Stop when idle")).toHaveValue("15");
  // A visible page follows changes made elsewhere without being touched.
  await h.ok("config", "set", "history-limit", "500");
  await expect(label("Commands to keep")).toHaveValue("500", { timeout: 15000 });
  await capture("settings");
  await capture("navigation", drawer, [phone]);
  await noSideScroll();
  await navigate("Connections");
  await action("denied", "Remove");
  await confirm("Remove");
  await expect(role("link", "denied")).toHaveCount(0);
  // A name that comes back is another connection, so it is checked again.
  const again = { env: "work", connection: "denied", uri: denied, offline: true };
  assert((await h.request("connection add", again)).ok);
  await cells(/^denied/)
    .getByText(rejected)
    .last()
    .waitFor();
  await action("environment work", "Remove");
  await dialog.getByText("atlas-main").waitFor();
  await confirm("Remove");
  await text("No connections");
  assert.deepEqual(vault(), []);
  assert.deepEqual(errors, []);
  await h.ok("server", "stop");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await heading("Runnel stopped");
  await capture("stopped");
  await assert.rejects(fetch(origin));
  assert(errors.every((message) => message.includes("net::ERR_CONNECTION_REFUSED")));
  assert(requests.every((request) => new URL(request).origin === origin));
  assert(!secretPattern.test(requests.join("") + (await Promise.all(responses)).join("")));
  writeFileSync(`${results}/ui-measurements.json`, `${JSON.stringify(evidence, null, 2)}\n`);
}
