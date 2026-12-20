// Capture the built UI against the same loopback database and private keyring as the browser check.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { runNpm } from "../../../scripts/npm-command.mjs";
import { screenshots, uiFixture } from "../../../scripts/ui-fixture.mjs";

const site = resolve(import.meta.dirname, "..");
const out = join(site, "src/assets/screens");
// The region of each capture that the site shows.
const regions = {
  connections: { width: 1280, height: 324 },
  "add-connection": { width: 940, height: 412 },
  browse: { width: 1280, height: 800 },
};

test("capture site screenshots", async (t) => {
  runNpm(["run", "build"], { cwd: resolve(site, "../.."), stdio: "inherit" });
  const { mongo, page, url } = await uiFixture(t);
  const connections = [
    { env: "work", name: "app" },
    { env: "work", name: "analytics" },
    { env: "personal", name: "local" },
  ];
  await page.goto(url);
  await page.getByRole("heading", { name: "Connections", exact: true }).waitFor();

  const shots = {};
  async function fillForm({ env, name }) {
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
    await page.getByLabel("Connection string", { exact: true }).fill(mongo.uri);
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
      shots["add-connection"] = await screenshots(page);
    }
    await save(connection.name);
  }

  await page.getByRole("link", { name: "Connections", exact: true }).first().click();
  for (const { name } of connections)
    await page
      .getByRole("row", { name: new RegExp(name) })
      .getByText("OK")
      .waitFor();
  shots.connections = await screenshots(page);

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
    .allTextContents();
  assert.equal(documents.length, 3);
  assert(documents.every((document) => document.includes('"plan": "pro"')));
  shots.browse = await screenshots(page);

  for (const [name, { width, height }] of Object.entries(regions))
    for (const theme of ["dark", "light"]) {
      const target = join(out, `${name}-${theme}.webp`);
      await sharp(shots[name][theme])
        .extract({ left: 0, top: 0, width, height })
        .webp({ quality: 88, effort: 6, smartSubsample: true })
        .toFile(target);
      process.stdout.write(`${target}\n`);
    }
});
