// Browser acceptance against the public tarballs, never a frontend development server.
import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { chromium } from "@playwright/test";
import { installLocal } from "./local-install.mjs";

const temporary = mkdtempSync(join(tmpdir(), "runnel-browser-"));
const consumer = join(temporary, "consumer installed #browser");
let fixture, browser, hostile, page;
let output = "",
  errors = "";
const samples = [];
const databaseIdleMs = process.platform === "win32" ? 6000 : 1800;
const clockTicks =
  process.platform === "linux"
    ? Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout.trim())
    : undefined;
function descendantPids(rootPid) {
  if (process.platform === "linux") {
    const parents = new Map();
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const status = readFileSync(`/proc/${entry}/status`, "utf8");
        parents.set(Number(entry), Number(status.match(/^PPid:\s+(\d+)/m)?.[1]));
      } catch {}
    }
    const selected = new Set([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, parent] of parents)
        if (selected.has(parent) && !selected.has(pid)) {
          selected.add(pid);
          changed = true;
        }
    }
    return [...selected];
  }
  if (process.platform === "win32") {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId; $ids = [System.Collections.Generic.HashSet[int]]::new(); [void]$ids.Add([int]$env:RUNNEL_MEASURE_ROOT); do { $changed = $false; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $changed = $true } } } while ($changed); @($ids) | ConvertTo-Json -Compress",
      ],
      {
        env: { ...process.env, RUNNEL_MEASURE_ROOT: String(rootPid) },
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const values = JSON.parse(result.stdout);
    return Array.isArray(values) ? values : values === null ? [] : [values];
  }
  return [rootPid];
}
const pause = (duration) => new Promise((resolve) => setTimeout(resolve, duration));
function requestFixture(type) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      fixture.off("message", listener);
      reject(new Error(`Fixture ${type} deadline`));
    }, 10000);
    const listener = (message) => {
      if (message.id === id) {
        clearTimeout(timer);
        fixture.off("message", listener);
        resolve(message);
      }
    };
    fixture.on("message", listener);
    fixture.send({ type, id });
  });
}
function resources(pids) {
  if (process.platform === "linux")
    return pids.map((pid) => {
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8");
        const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
        const stat = raw
          .slice(raw.lastIndexOf(")") + 1)
          .trim()
          .split(/\s+/);
        return {
          pid,
          rssBytes: Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0) * 1024,
          cpuSeconds: (Number(stat[11]) + Number(stat[12])) / clockTicks,
        };
      } catch {
        return { pid, exited: true };
      }
    });
  if (process.platform === "win32") {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ids = $env:RUNNEL_MEASURE_PIDS | ConvertFrom-Json; @($ids | ForEach-Object { $p = Get-Process -Id $_ -ErrorAction SilentlyContinue; if ($p) { @{pid=$p.Id; rssBytes=$p.WorkingSet64; cpuSeconds=$p.TotalProcessorTime.TotalSeconds} } }) | ConvertTo-Json -Compress",
      ],
      {
        env: { ...process.env, RUNNEL_MEASURE_PIDS: JSON.stringify(pids) },
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const values = JSON.parse(result.stdout || "[]");
    return Array.isArray(values) ? values : values === null ? [] : [values];
  }
  return pids.map((pid) => ({ pid, rssUnavailable: true }));
}
async function sample(stage, status) {
  const stats = (await requestFixture("stats")).stats;
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  await session.detach();
  const backendPids = [
    stats.process.pid,
    ...stats.daemonPids,
    ...(status?.worker?.pid ? [status.worker.pid] : []),
  ];
  const browserPids = descendantPids(processInfo.find((item) => item.type === "browser").id);
  samples.push({
    stage,
    elapsedMs: performance.now(),
    backendProcessCount: backendPids.length,
    backend: resources(backendPids),
    managerCpuMicroseconds: stats.process.cpu,
    browserProcessCount: browserPids.length,
    browser: resources(browserPids),
    browserCpuSeconds: processInfo.reduce((total, item) => total + item.cpuTime, 0),
  });
  return stats;
}
try {
  installLocal(process.cwd(), consumer);
  const fixturePath = join(consumer, "installed-ui-fixture.mjs");
  writeFileSync(fixturePath, readFileSync(new URL("./installed-ui-fixture.mjs", import.meta.url)));
  const beforeStartup = performance.now();
  fixture = fork(fixturePath, ["--serve"], {
    cwd: consumer,
    env: { ...process.env, RUNNEL_HOME: join(consumer, "browser-catalog") },
    execArgv: [],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  fixture.stdout.setEncoding("utf8");
  fixture.stderr.setEncoding("utf8");
  fixture.stdout.on("data", (value) => {
    output += value;
  });
  fixture.stderr.on("data", (value) => {
    errors += value;
  });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Installed manager startup deadline: ${errors}`)),
      15000
    );
    fixture.once("message", (message) => {
      clearTimeout(timer);
      assert.equal(message.type, "ready");
      resolve(message);
    });
    fixture.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Installed fixture exited ${code}: ${errors}`));
    });
  });
  const startupMs = performance.now() - beforeStartup;
  const origin = ready.origin;
  const launchOptions = { headless: true };
  if (process.env.RUNNEL_BROWSER_EXECUTABLE_PATH)
    launchOptions.executablePath = process.env.RUNNEL_BROWSER_EXECUTABLE_PATH;
  browser = await chromium.launch(launchOptions);
  const context = await browser.newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  page = await context.newPage();
  let expectedAbortedResponse = false;
  // A failed connection test answers 400, which Chromium logs as a failed resource.
  let expectedFailedTests = 0;
  const failures = [],
    consoleErrors = [],
    responses = [];
  const requestedOrigins = new Set();
  page.on("request", (request) => requestedOrigins.add(new URL(request.url()).origin));
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      if (expectedAbortedResponse && message.text().includes("net::ERR_FAILED"))
        expectedAbortedResponse = false;
      else if (expectedFailedTests > 0 && message.text().includes("status of 400"))
        expectedFailedTests--;
      else consoleErrors.push(message.text());
    }
  });
  page.on("response", async (response) => {
    if (response.url().startsWith(origin)) responses.push(await response.text().catch(() => ""));
  });
  const loadStart = performance.now();
  await page.goto(ready.url);
  await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  const firstPageMs = performance.now() - loadStart;
  // The one-time code leaves the address bar; nothing is kept in cookies or storage.
  assert.equal(new URL(page.url()).hash, "");
  assert.equal((await context.cookies()).length, 0);
  const storage = () =>
    page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)]);
  assert.deepEqual(await storage(), [[], []]);
  await page.getByText("No connections", { exact: true }).waitFor();
  process.stdout.write("Browser paired with installed manager\n");
  const initial = await sample("open-manager-no-database");
  assert.equal(initial.reads, 0);
  assert.equal(initial.writes, 0);
  assert.equal(initial.inspections, 0);
  assert.equal(initial.daemonPids.length, 0);

  const shots = process.env.RUNNEL_UI_SCREENSHOT;
  const shot = (name) => shots?.replace(/\.png$/, `-${name}.png`);
  const sizes = [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ];
  // Every screen in both themes at desktop and phone width, with the theme following the OS.
  async function capture(name, open) {
    if (!shots) return;
    for (const button of await page.getByRole("button", { name: "Dismiss" }).all())
      await button.click().catch(() => undefined);
    await page.getByRole("button", { name: "Dismiss" }).first().waitFor({ state: "detached" });
    for (const colorScheme of ["dark", "light"])
      for (const size of sizes) {
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize(size);
        await page.evaluate(() => window.scrollTo(0, 0));
        if (open) await open(size);
        await page.screenshot({
          path: shot(`${name}-${colorScheme}-${size.width}`),
          animations: "disabled",
        });
        if (open) {
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "detached" });
          await page.getByRole("menu").waitFor({ state: "detached" });
        }
      }
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  // No screen may scroll sideways, at any width.
  async function noSideScroll() {
    for (const width of [1440, 1280, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        `Horizontal scroll at ${width}px on ${page.url()}`
      );
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  await capture("connections-empty");

  // Settings: idle pool close, server idle exit, history size, theme. Saved on commit. The
  // short server idle is fixture-only; it applies from the next server start.
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  const idle = page.getByLabel("Stop server when idle for", { exact: true });
  await idle.fill(String(databaseIdleMs / 60000));
  await idle.press("Enter");
  const history = page.getByLabel("History size", { exact: true });
  await history.fill("200");
  await history.press("Enter");
  // A committed value says so beside its field.
  await page.getByRole("status").getByText("Saved", { exact: true }).first().waitFor();
  await page.getByText("Dark", { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.getByText("System", { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "system");
  // Following a sidebar link from the keyboard keeps focus on that link.
  const connectionsLink = page.getByRole("link", { name: "Connections", exact: true }).first();
  await connectionsLink.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  assert.equal(await connectionsLink.evaluate((el) => el === document.activeElement), true);
  assert.equal(await connectionsLink.getAttribute("aria-current"), "page");
  process.stdout.write("Settings passed\n");

  // Add: a new environment with its first connection. Saving opens it and tests it.
  const uri =
    "mongodb://synthetic:private-browser-value@fixture.invalid/accounts?authSource=authentication";
  await page.getByRole("link", { name: "Add connection" }).first().click();
  await page.getByRole("heading", { name: "Add connection", exact: true }).waitFor();
  await page.getByLabel("New environment name").fill("work");
  const secret = page.getByLabel("Connection string", { exact: true });
  await secret.fill(uri);
  assert.equal(await secret.getAttribute("type"), "password");
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "fixture");
  await page.getByLabel("Name", { exact: true }).fill("atlas");
  await capture("add-connection");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("heading", { name: "atlas", exact: true }).waitFor();
  await page.getByText("OK", { exact: true }).waitFor();
  await page.getByText("accounts", { exact: true }).waitFor();
  await page.getByText("reports", { exact: true }).waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  const saved = await sample("save-and-test");
  assert.equal(saved.writes, 1);
  assert.equal(saved.inspections, 1);
  assert(
    !readFileSync(join(consumer, "browser-catalog/catalog.json"), "utf8").includes(
      "private-browser-value"
    )
  );
  process.stdout.write("Add and test-on-save passed\n");

  // A reload drops the in-memory session; only a fresh one-time link opens a new one.
  await page.reload();
  await page.getByRole("heading", { name: "Open a new link", exact: true }).waitFor();
  await page.goto((await requestFixture("pair")).url);
  await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, "");
  const unpaired = await context.newPage();
  await unpaired.goto(origin);
  await unpaired.getByRole("heading", { name: "Open a new link", exact: true }).waitFor();
  await unpaired.close();

  // A second connection in the existing environment; its test fails and says why.
  expectedFailedTests = 1;
  await page.getByRole("link", { name: "Add connection" }).first().click();
  assert.equal(await page.getByRole("radio", { name: "work" }).isChecked(), true);
  await page
    .getByLabel("Connection string", { exact: true })
    .fill("mongodb://synthetic:second-browser-value@unreachable.invalid/reports");
  assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "unreachable");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("heading", { name: "unreachable", exact: true }).waitFor();
  await page.getByText("Failed", { exact: true }).waitFor();
  await page.getByText("DatabaseUnavailable", { exact: true }).waitFor();
  await capture("connection-failed");
  process.stdout.write("Failed test shows its error code\n");

  // Test again from the table's row menu.
  await page.getByRole("link", { name: "Connections", exact: true }).first().click();
  await page.getByRole("button", { name: "Actions for atlas", exact: true }).click();
  await page.getByRole("menuitem", { name: "Test", exact: true }).click();
  await page.getByRole("row", { name: /atlas/ }).getByText("OK", { exact: true }).waitFor();
  assert.equal((await requestFixture("stats")).stats.inspections, 3);

  // Replace credential: checked against the server first, then stored.
  await page.getByRole("link", { name: "atlas", exact: true }).click();
  await page.getByRole("heading", { name: "atlas", exact: true }).waitFor();
  await page.getByRole("button", { name: "Replace credential", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("Connection string", { exact: true })
    .fill("mongodb://synthetic:replacement-browser-value@replaced.invalid/accounts");
  await page.getByRole("dialog").getByRole("button", { name: "Replace", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByText("Credential replaced", { exact: true }).waitFor();
  await page.getByText("replaced.invalid", { exact: true }).waitFor();
  await page.getByText("Not tested", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await page.getByText("OK", { exact: true }).waitFor();
  process.stdout.write("Replace credential passed\n");

  // Rename the connection from its page; the address follows.
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("atlas-main");
  await page.getByRole("dialog").getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("heading", { name: "atlas-main", exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, "#/c/work/atlas-main");
  await capture("connection");
  for (const [name, button] of [
    ["dialog-rename", "Rename"],
    ["dialog-remove", "Remove"],
    ["dialog-replace", "Replace credential"],
  ])
    await capture(name, async () => {
      await page.getByRole("button", { name: button, exact: true }).first().click();
      await page.getByRole("dialog").waitFor();
    });

  // A lost response is reported, never replayed, and the page reloads what was committed.
  let lostResponseCalls = 0;
  expectedAbortedResponse = true;
  await page.route("**/api/operation", async (route) => {
    lostResponseCalls++;
    await route.fetch({ maxRetries: 0 });
    await route.abort("failed");
  });
  await page.getByRole("link", { name: "Connections", exact: true }).first().click();
  await page.getByRole("button", { name: "Actions for environment work", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename environment", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("office");
  await page.getByRole("dialog").getByRole("button", { name: "Rename", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText(/No response from the server/)
    .waitFor();
  await pause(300);
  assert.equal(lostResponseCalls, 1);
  await page.unroute("**/api/operation");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Actions for environment office", exact: true }).waitFor();
  // And a normal rename back.
  await page.getByRole("button", { name: "Actions for environment office", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rename environment", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill("work");
  await page.getByRole("dialog").getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Actions for environment work", exact: true }).waitFor();
  process.stdout.write("Rename and lost-response recovery passed\n");
  // Keyboard focus on a row draws a ring around the whole row.
  await page.keyboard.press("Tab");
  const rowLink = page.getByRole("link", { name: "atlas-main", exact: true });
  await rowLink.focus();
  assert.deepEqual(
    await rowLink.evaluate((el) => {
      const ring = getComputedStyle(el, "::after");
      return [el.matches(":focus-visible"), ring.outlineStyle, ring.outlineWidth];
    }),
    [true, "solid", "2px"]
  );
  await rowLink.blur();
  await capture("connections");
  await capture("menu", async () => {
    await page.getByRole("button", { name: "Actions for atlas-main", exact: true }).click();
    await page.getByRole("menu").waitFor();
  });
  await noSideScroll();

  // Activity lists agent operations by name.
  await requestFixture("history");
  await page.getByRole("link", { name: "Activity", exact: true }).first().click();
  await page.getByRole("heading", { name: "Activity", exact: true }).waitFor();
  await page.getByText("aggregate", { exact: true }).waitFor();
  await page.getByText("DatabaseUnavailable", { exact: true }).waitFor();
  await capture("activity");
  await noSideScroll();

  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  await noSideScroll();
  process.stdout.write("Activity passed\n");

  // Browse: pick a connection and database, open a collection, page, filter and count.
  await page.getByRole("link", { name: "Browse", exact: true }).first().click();
  await page.getByRole("heading", { name: "Browse", exact: true }).waitFor();
  const choose = async (label, option) => {
    await page.getByRole("button", { name: label }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  await choose("Connection", "work / atlas-main");
  await choose("Database", "accounts");
  const collectionsNav = page.getByRole("navigation", { name: "Collections" });
  await collectionsNav.getByRole("button", { name: "customers", exact: true }).click();
  const documentsList = page.getByRole("list", { name: "Documents" });
  await page.getByText("1–20", { exact: true }).waitFor();
  await page.getByText("Truncated at 20 documents", { exact: true }).waitFor();
  assert.equal(await documentsList.getByRole("listitem").count(), 20);
  assert.match(await documentsList.getByRole("listitem").first().innerText(), /"\$oid"/);
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.getByText("21–30", { exact: true }).waitFor();
  assert.equal(await documentsList.getByRole("listitem").count(), 10);
  assert.equal(
    await page.getByRole("button", { name: "Next page", exact: true }).isDisabled(),
    true
  );
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await page.getByText("1–20", { exact: true }).waitFor();
  const filterField = page.getByLabel("Filter", { exact: true });
  await filterField.fill('{ "plan": "pro" }');
  await filterField.press("Enter");
  await page.getByText("1–15", { exact: true }).waitFor();
  const filtered = await documentsList.getByRole("listitem").allInnerTexts();
  assert.equal(filtered.length, 15);
  assert(filtered.every((text) => text.includes('"plan": "pro"')));
  // Relaxed EJSON for reading: plain numbers and ISO dates, ObjectId kept as a wrapper.
  assert(filtered[0].includes('"seats": 1,'), filtered[0]);
  assert(filtered[0].includes('"createdAt": { "$date": "2026-01-01T00:00:00Z" }'), filtered[0]);
  await page.getByText("Truncated at 20 documents", { exact: true }).waitFor({ state: "detached" });
  await capture("browse");
  await noSideScroll();
  // A document copies as it reads.
  const firstDocument = documentsList.getByRole("listitem").first();
  await firstDocument.hover();
  await firstDocument.getByRole("button", { name: "Copy document", exact: true }).click();
  await firstDocument.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    await firstDocument.locator("pre").textContent()
  );
  // Switching to Count runs it with the same filter; Run is not needed.
  await page.getByRole("radio", { name: "Count", exact: true }).check({ force: true });
  await page.getByText("15", { exact: true }).waitFor();
  await capture("browse-count");
  // A document over the byte budget leaves an empty page; Next steps past it and Previous
  // returns to the exact page start.
  await collectionsNav.getByRole("button", { name: "attachments", exact: true }).click();
  await page.getByText("Truncated at 512 KiB", { exact: true }).waitFor();
  assert.equal(await documentsList.count(), 0);
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await page.getByText("2–2", { exact: true }).waitFor();
  const longDocument = documentsList.locator("pre");
  const longDocumentText = await longDocument.textContent();
  assert.match(longDocumentText, /"_id": "small"/);
  assert.match(longDocumentText, /(?:abcdefghij){20}-body-end/);
  assert.match(longDocumentText, /^ {52}"leaf": "deep-end"$/m);
  await capture("browse-long-document");
  await page.setViewportSize(sizes[1]);
  await page.evaluate(() => document.fonts.ready);
  const narrowLayout = {};
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    narrowLayout[colorScheme] = await longDocument.evaluate((pre) => {
      const box = pre.getBoundingClientRect();
      const panel = pre.closest("section").getBoundingClientRect();
      return {
        textOverflow: pre.scrollWidth - pre.clientWidth,
        panelOverflow: Math.max(0, panel.left - box.left, box.right - panel.right),
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
  }
  const noOverflow = { textOverflow: 0, panelOverflow: 0, pageOverflow: 0 };
  assert.deepEqual(
    narrowLayout,
    { dark: noOverflow, light: noOverflow },
    "Browse document or page overflows at 390 px"
  );
  // The long string is one coloured value, and the document copies exactly at phone width.
  assert.equal(
    await longDocument.locator("span", { hasText: "-body-end" }).textContent(),
    `"${"abcdefghij".repeat(20)}-body-end"`
  );
  const longItem = documentsList.getByRole("listitem").first();
  await longItem.getByRole("button", { name: "Copy document", exact: true }).click();
  await longItem.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), longDocumentText);
  await page.setViewportSize(sizes[0]);
  await page.getByRole("button", { name: "Previous page", exact: true }).click();
  await page.getByText("Truncated at 512 KiB", { exact: true }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Previous page", exact: true }).isDisabled(),
    true
  );

  // Highlighting: keys, $ type keys, strings and numbers each take their own colour, at least
  // 4.5:1 in both themes. Values are text, never markup, and copy exactly as shown.
  await collectionsNav.getByRole("button", { name: "invoices", exact: true }).click();
  await page.getByText("1–1", { exact: true }).waitFor();
  const invoice = documentsList.getByRole("listitem").first();
  const invoicePre = invoice.locator("pre");
  const invoiceText = await invoicePre.textContent();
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
  assert.equal(
    await invoicePre.evaluate((pre) =>
      [...pre.querySelectorAll("*")].every((el) => el.tagName === "SPAN" && !el.children.length)
    ),
    true,
    "Document text rendered as markup"
  );
  const palette = {};
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    palette[colorScheme] = await invoicePre.evaluate((pre) => {
      const rgb = (css) =>
        css
          .match(/[\d.]+/g)
          .slice(0, 3)
          .map(Number);
      const luminance = (css) => {
        const [r, g, b] = rgb(css).map((v) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let backdrop = pre;
      while (getComputedStyle(backdrop).backgroundColor === "rgba(0, 0, 0, 0)")
        backdrop = backdrop.parentElement;
      const behind = luminance(getComputedStyle(backdrop).backgroundColor);
      const contrast = (css) => {
        const [a, b] = [luminance(css), behind].sort((x, y) => y - x);
        return (a + 0.05) / (b + 0.05);
      };
      const spans = [...pre.querySelectorAll("span")];
      const colour = (text) => getComputedStyle(spans.find((s) => s.textContent === text)).color;
      return {
        key: colour('"number"'),
        type: colour('"$oid"'),
        string: colour('"INV-0001"'),
        number: colour("0.25"),
        literals: [colour("true"), colour("null")],
        plain: getComputedStyle(pre).color,
        minimum: Math.min(
          contrast(getComputedStyle(pre).color),
          ...spans.map((s) => contrast(getComputedStyle(s).color))
        ),
      };
    });
  }
  for (const [colorScheme, colours] of Object.entries(palette)) {
    const { key, type, string, number, plain } = colours;
    assert.equal(new Set([key, type, string, number, plain]).size, 5, colorScheme);
    assert.deepEqual(colours.literals, [number, number], colorScheme);
    assert(colours.minimum >= 4.5, `${colorScheme} code contrast ${colours.minimum}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await capture("browse-highlighting");
  await invoice.hover();
  await invoice.getByRole("button", { name: "Copy document", exact: true }).click();
  await invoice.getByRole("button", { name: "Copied", exact: true }).waitFor();
  const copiedInvoice = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copiedInvoice, invoiceText);
  assert.equal(
    JSON.parse(copiedInvoice).note,
    'Quoted "text", a \\ backslash and <b>not markup</b>'
  );

  // The sidebar collapses to an icon rail from the keyboard, for more room on a laptop. Links
  // keep their names and still navigate; it expands again from the same button.
  const sidebar = page.locator("aside#sidebar");
  const width = async (locator) => Math.round((await locator.boundingBox()).width);
  const mainWide = await width(page.locator("main"));
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).focus();
  await page.keyboard.press("Enter");
  const expandSidebar = page.getByRole("button", { name: "Expand sidebar", exact: true });
  await expandSidebar.waitFor();
  assert.equal(await expandSidebar.evaluate((button) => button === document.activeElement), true);
  assert.equal(await width(sidebar), 49);
  assert.equal(await width(page.locator("main")), mainWide + 224 - 49);
  const rail = sidebar.getByRole("navigation", { name: "Main" });
  // Each link is an icon-only square that keeps its name.
  for (const name of ["Connections", "Browse", "Activity", "Settings"])
    assert.equal(await width(rail.getByRole("link", { name, exact: true })), 32, name);
  await capture("browse-collapsed");
  await rail.getByRole("link", { name: "Activity", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Activity", exact: true }).waitFor();
  await noSideScroll();
  // Below md the rail gives way to the top bar, and the drawer keeps its labels.
  await page.setViewportSize(sizes[1]);
  assert.equal(await expandSidebar.isVisible(), false);
  await page.getByRole("button", { name: "Open navigation" }).click();
  assert.equal(
    await page.getByRole("dialog").getByText("Browse", { exact: true }).isVisible(),
    true
  );
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.setViewportSize(sizes[0]);
  await expandSidebar.focus();
  await page.keyboard.press(" ");
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).waitFor();
  assert.equal(await width(sidebar), 224);
  assert((await width(sidebar.getByRole("link", { name: "Activity", exact: true }))) > 32);
  process.stdout.write(
    "Browse, filtered find, paging and count, highlighting and sidebar collapse passed\n"
  );

  const pairUrl = (await requestFixture("pair")).url;
  const pairCode = new URLSearchParams(new URL(pairUrl).hash.slice(1)).get("pair");
  const paired = await fetch(`${origin}/api/session`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code: pairCode }),
  });
  assert.equal(paired.status, 200);
  const { token } = await paired.json();
  const api = async (path, body) => {
    const result = await fetch(`${origin}${path}`, {
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { Origin: origin, "Content-Type": "application/json" }),
      },
    });
    return { status: result.status, body: await result.json() };
  };
  const configuration = (await api("/api/configuration")).body;
  assert.equal(configuration.settings.idleTimeoutMs, databaseIdleMs);
  assert.equal(configuration.settings.historyLimit, 200);
  assert.equal(configuration.settings.theme, "system");
  assert.equal(
    (await api("/api/operation", { action: "test", env: "work", connection: "atlas-main" })).status,
    200
  );
  assert.deepEqual(
    configuration.environments[0].connections.map((item) => item.name),
    ["atlas-main", "unreachable"]
  );
  const running = (await api("/api/status")).body;
  assert.equal(running.running, true);
  // Connection tests run inside the server; only a script starts a child process.
  assert.equal(running.worker.pid, undefined);
  await sample("explicit-test-database-processes", running);
  // Metadata polling must not rearm the database daemon's fixture-specific idle timer.
  const idleStart = performance.now();
  let stopped = false;
  while (performance.now() - idleStart < databaseIdleMs + 8000) {
    await api("/api/configuration");
    const status = (await api("/api/status")).body;
    if (!status.running) {
      stopped = true;
      break;
    }
    await pause(100);
  }
  assert(stopped, "Configuration/status polling kept the database daemon alive");
  await pause(100);
  await sample("database-idle-manager-still-open");
  process.stdout.write("Metadata polling did not renew database idle\n");
  // A different loopback origin is hostile. It receives no CORS capability or session authority.
  hostile = createServer((_request, response) => {
    response.end("<!doctype html><title>Owned hostile origin fixture</title>");
  });
  await new Promise((resolve) => hostile.listen(0, "127.0.0.1", resolve));
  const hostileOrigin = `http://127.0.0.1:${hostile.address().port}`;
  const hostilePage = await context.newPage();
  await hostilePage.goto(hostileOrigin);
  const blocked = await hostilePage.evaluate(async (target) => {
    try {
      await fetch(`${target}/api/operation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stopServer" }),
      });
      return false;
    } catch {
      return true;
    }
  }, origin);
  assert.equal(blocked, true);
  const denied = await fetch(`${origin}/api/operation`, {
    method: "POST",
    headers: {
      Origin: hostileOrigin,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "stopServer" }),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);
  await hostilePage.close();
  assert.equal((await api("/api/status")).status, 200);

  // Back to a production idle, then a test starts the database server again so Settings
  // shows its memory.
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  const idleAgain = page.getByLabel("Stop server when idle for", { exact: true });
  await idleAgain.fill("30");
  await idleAgain.press("Enter");
  await page.getByRole("link", { name: "Connections", exact: true }).first().click();
  await page.getByRole("button", { name: "Actions for atlas-main", exact: true }).click();
  await page.getByRole("menuitem", { name: "Test", exact: true }).click();
  await page
    .getByRole("row", { name: /atlas-main/ })
    .getByText("OK", { exact: true })
    .waitFor();
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await page.getByText(/^\d+ MB$/).waitFor();
  assert.equal(await idleAgain.inputValue(), "30");
  // A change made elsewhere shows in the open page's inputs once the page refreshes.
  const before = (await api("/api/configuration")).body;
  assert.equal(
    (
      await api("/api/operation", {
        action: "settings",
        patch: { historyLimit: 500 },
        revision: before.revision,
      })
    ).status,
    200
  );
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForFunction(
    () => document.getElementById("setting-historyLimit")?.value === "500"
  );
  await capture("settings");
  if (shots) {
    for (const colorScheme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Open navigation" }).click();
      await page.getByRole("dialog").getByRole("link", { name: "Connections" }).waitFor();
      await page.screenshot({
        path: shot(`navigation-${colorScheme}-390`),
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  // Remove: a connection from its row menu, then one from its page. One confirmation each.
  await page.getByRole("link", { name: "Connections", exact: true }).first().click();
  await page.getByRole("button", { name: "Actions for unreachable", exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("link", { name: "unreachable", exact: true }).waitFor({ state: "detached" });
  await page.getByRole("link", { name: "atlas-main", exact: true }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  await page.getByText("No connections", { exact: true }).first().waitFor();
  assert.equal((await requestFixture("stats")).stats.removals, 3);
  process.stdout.write("Remove passed\n");

  assert.equal(
    await page.evaluate(() => document.documentElement.outerHTML.includes("browser-value")),
    false
  );
  assert(!/browser-value|synthetic:/.test(responses.join("")));
  assert(!/browser-value/.test(output + errors));
  assert.deepEqual(await storage(), [[], []]);
  assert.deepEqual([...requestedOrigins], [origin]);
  assert.deepEqual(failures, []);
  assert.deepEqual(consoleErrors, []);
  assert.equal(expectedFailedTests, 0);
  if (process.env.RUNNEL_TASTE_INSPECTOR) {
    const inspectUrl = (await requestFixture("pair")).url;
    const inspector = spawn(
      process.execPath,
      [
        process.env.RUNNEL_TASTE_INSPECTOR,
        inspectUrl,
        "--app",
        "--widths",
        "1440",
        "--out",
        process.env.RUNNEL_TASTE_OUTPUT,
      ],
      { env: process.env, stdio: ["ignore", "pipe", "pipe"] }
    );
    let report = "";
    inspector.stdout.on("data", (data) => {
      report += data;
    });
    inspector.stderr.on("data", (data) => {
      report += data;
    });
    const code = await new Promise((resolve) => inspector.once("exit", resolve));
    writeFileSync(join(process.env.RUNNEL_TASTE_OUTPUT, "run.log"), `exit ${code}\n${report}`);
    process.stdout.write(`Taste inspector exit ${code}\n`);
  }
  await sample("quiet-manager-before-idle-measurement");
  await pause(1000);
  await sample("quiet-manager-after-one-second");
  // Stop server from Settings. One confirmation.
  const shutdownStart = performance.now();
  await page.getByRole("link", { name: "Settings", exact: true }).first().click();
  await page.getByRole("button", { name: "Stop server", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("heading", { name: "Server stopped", exact: true }).waitFor();
  await capture("server-stopped");
  await assert.rejects(() => fetch(`${origin}/api/status`));
  const shutdownMs = performance.now() - shutdownStart;
  await requestFixture("stats"); // Fixture harness remains to clean its owned daemon.
  const evidence = {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    browser: browser.version(),
    startupMs,
    firstPageMs,
    managerShutdownMs: shutdownMs,
    methodology:
      "Headless Chromium opens assets from a temporary installed tarball consumer. Manager and daemon are separate owned Node processes; only a connection test starts the daemon, which runs the fake native driver in process. RSS is the OS working set per PID. Browser process count includes the OS descendant tree rooted at the Chromium browser PID, including Linux zygotes. CPU seconds are cumulative OS process time and Chromium SystemInfo time; manager CPU is also recorded from process.cpuUsage. Quiet samples are one second apart. The test harness and npm installer are excluded. Short platform-specific database idle setting is fixture-only; production default remains five minutes. Synthetic fake vault/provider only. Native Windows measurements are produced only by the Windows job.",
    samples,
  };
  if (process.env.RUNNEL_UI_EVIDENCE)
    writeFileSync(process.env.RUNNEL_UI_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify(evidence, null, 2)}\nInstalled browser pairing, add, test, replace, rename, remove, activity, browse, settings, hostile-origin isolation, URI redaction, idle and server stop passed\n`
  );
} catch (error) {
  if (page && process.env.RUNNEL_UI_SCREENSHOT)
    await page
      .screenshot({ path: process.env.RUNNEL_UI_SCREENSHOT.replace(/\.png$/, "-failure.png") })
      .catch(() => undefined);
  throw error;
} finally {
  if (browser) await browser.close();
  if (hostile) await new Promise((resolve) => hostile.close(resolve));
  if (fixture && fixture.exitCode === null) {
    fixture.send({ type: "stop" });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        fixture.kill();
        reject(new Error("Owned UI fixture cleanup deadline"));
      }, 10000);
      fixture.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  rmSync(temporary, { recursive: true, force: true });
}
