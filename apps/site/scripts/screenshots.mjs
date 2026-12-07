// Refreshes the UI screenshots on the site.
//
//   npm run screenshots -w @runnel/site
//
// Builds the CLI, installs its tarball in a temporary directory and starts the installed
// manager with the synthetic fixture the browser check uses (no vault, no database). Adds
// a few realistic connections through the UI, captures Connections, Add connection and
// a filtered find in Browse in both themes, then crops them and writes WebP files to
// src/assets/screens. Needs Chromium: `npm exec -- playwright install chromium`.
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import sharp from "sharp";

const site = resolve(fileURLToPath(import.meta.url), "../..");
const root = resolve(site, "../..");
const out = join(site, "src/assets/screens");
const { installLocal } = await import(join(root, "scripts/local-install.mjs"));

// Synthetic credentials: the fixture never connects, and every test reports OK.
const connections = [
  {
    env: "work",
    name: "app",
    uri: "mongodb+srv://reader:example-password@cluster0.example.mongodb.net/app",
  },
  {
    env: "work",
    name: "analytics",
    uri: "mongodb+srv://analyst:example-password@analytics.example.mongodb.net/events",
  },
  { env: "personal", name: "local", uri: "mongodb://localhost:27017/sandbox" },
];
// The region of each capture that the site shows.
const regions = {
  connections: { width: 1280, height: 324 },
  "add-connection": { width: 940, height: 412 },
  browse: { width: 1280, height: 800 },
};

const build = spawnSync("npm", ["run", "build"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (build.status !== 0) process.exit(build.status ?? 1);

const temporary = mkdtempSync(join(tmpdir(), "runnel-site-shots-"));
const consumer = join(temporary, "consumer");
let fixture, browser;
try {
  installLocal(root, consumer);
  const fixturePath = join(consumer, "installed-ui-fixture.mjs");
  copyFileSync(join(root, "scripts/installed-ui-fixture.mjs"), fixturePath);
  fixture = fork(fixturePath, ["--serve"], {
    cwd: consumer,
    env: { ...process.env, RUNNEL_HOME: join(consumer, "catalog") },
    execArgv: [],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const ready = await new Promise((done, fail) => {
    fixture.once("message", done);
    fixture.once("exit", (code) => fail(new Error(`Fixture exited ${code}`)));
  });
  assert.equal(ready.type, "ready");

  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(ready.url);
  await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();

  const shots = {};
  async function capture(name) {
    for (const button of await page.getByRole("button", { name: "Dismiss" }).all())
      await button.click().catch(() => undefined);
    await page.getByRole("button", { name: "Dismiss" }).first().waitFor({ state: "detached" });
    for (const colorScheme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(() => window.scrollTo(0, 0));
      shots[`${name}-${colorScheme}`] = await page.screenshot({ animations: "disabled" });
    }
  }

  async function fillForm({ env, name, uri }) {
    await page.getByRole("link", { name: "Connections", exact: true }).first().click();
    await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();
    await page.getByRole("link", { name: "Add connection" }).first().click();
    await page.getByRole("heading", { name: "Add connection", exact: true }).waitFor();
    // The environment chips are visually hidden radios; click their visible labels.
    const chips = page.getByRole("radiogroup");
    if (await page.getByRole("radio", { name: env, exact: true }).count())
      await chips.getByText(env, { exact: true }).click();
    else {
      if (await page.getByRole("radio", { name: "New", exact: true }).count())
        await chips.getByText("New", { exact: true }).click();
      await page.getByLabel("New environment name").fill(env);
    }
    await page.getByLabel("Connection string", { exact: true }).fill(uri);
    await page.getByLabel("Name", { exact: true }).fill(name);
  }
  async function save(name) {
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
    await page.getByText("OK", { exact: true }).waitFor();
  }

  for (const [index, connection] of connections.entries()) {
    await fillForm(connection);
    // The second connection shows the form with an existing environment chosen.
    if (index === 1) {
      await page.getByLabel("Name", { exact: true }).focus();
      await capture("add-connection");
    }
    await save(connection.name);
  }

  await page.getByRole("link", { name: "Connections", exact: true }).first().click();
  for (const { name } of connections)
    await page
      .getByRole("row", { name: new RegExp(name) })
      .getByText("OK")
      .waitFor();
  await capture("connections");

  await page.getByRole("link", { name: "Browse", exact: true }).first().click();
  await page.getByRole("heading", { name: "Browse", exact: true }).waitFor();
  await page.getByRole("button", { name: "Connection" }).click();
  await page.getByRole("option", { name: "work / app", exact: true }).click();
  const database = page.getByRole("button", { name: "Database", disabled: false });
  // Select accounts with the picker's keyboard type-ahead.
  await database.press("a");
  await database.getByText("accounts", { exact: true }).waitFor();
  await page
    .getByRole("navigation", { name: "Collections" })
    .getByRole("button", { name: "customers", exact: true })
    .click();
  const query = page.getByRole("form", { name: "Query" });
  await query.getByLabel("Filter", { exact: true }).fill('{ "plan": "pro" }');
  await query.getByLabel("Limit", { exact: true }).fill("3");
  await query.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByText("1–3", { exact: true }).waitFor();
  const documents = await page
    .getByRole("list", { name: "Documents" })
    .getByRole("listitem")
    .allInnerTexts();
  assert.equal(documents.length, 3);
  assert(documents.every((document) => document.includes('"plan": "pro"')));
  await capture("browse");

  for (const [name, { width, height }] of Object.entries(regions))
    for (const theme of ["dark", "light"]) {
      const target = join(out, `${name}-${theme}.webp`);
      await sharp(shots[`${name}-${theme}`])
        .extract({ left: 0, top: 0, width, height })
        .webp({ quality: 88, effort: 6, smartSubsample: true })
        .toFile(target);
      process.stdout.write(`${target}\n`);
    }
} finally {
  await browser?.close();
  if (fixture?.connected) {
    fixture.send({ type: "stop" });
    await new Promise((done) => fixture.once("disconnect", done));
  }
  rmSync(temporary, { recursive: true, force: true });
}
