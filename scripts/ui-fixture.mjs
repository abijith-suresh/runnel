import { chromium } from "@playwright/test";
import { BSON } from "mongodb";
import { harness } from "../apps/cli/test/harness.mts";
import { mongod } from "../apps/cli/test/mongod.mts";

export async function uiFixture(t) {
  const plans = ["pro", "free"];
  const customers = Array.from({ length: 30 }, (_, index) => ({
    _id: new BSON.ObjectId((0x65a1f0000000000000000000n + BigInt(index)).toString(16)),
    name: `customer-${String(index + 1).padStart(2, "0")}`,
    plan: plans[index % 2],
    seats: new BSON.Int32((index % 7) + 1),
    createdAt: new Date(Date.UTC(2026, 0, 1 + index)),
  }));
  let nested = { leaf: "deep-end" };
  for (let depth = 0; depth < 24; depth++) nested = { nested };
  // The first attachment alone exceeds the 512 KiB page budget.
  const attachments = [
    { _id: "oversized", body: "x".repeat(600 * 1024) },
    { _id: "small", body: `${"abcdefghij".repeat(20)}-body-end`, nested },
  ];
  // Every value kind the viewer colours, and text that must never render as markup.
  const invoices = [
    {
      _id: new BSON.ObjectId("65a1f00000000000000000ff"),
      number: "INV-0001",
      note: 'Quoted "text", a \\ backslash and <b>not markup</b>',
      total: new BSON.Decimal128("1499.99"),
      ledger: BSON.Long.fromString("9007199254740993"),
      ratio: new BSON.Double(0.25),
      paid: true,
      voidedAt: null,
      checksum: new BSON.Binary(Buffer.from("runnel"), 0),
      lines: [{ sku: "seat", qty: new BSON.Int32(3), tags: [] }],
      meta: {},
    },
  ];

  const mongo = await mongod(t, {
    databases: ["accounts", "reports"],
    byCollection: { customers, attachments, invoices },
  });
  const h = harness(t);
  const link = async () => {
    const { origin, code } = await h.link();
    return `${origin}/#pair=${code}`;
  };
  const url = await link();
  const browser = await chromium.launch({
    executablePath: process.env.RUNNEL_BROWSER_EXECUTABLE_PATH,
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  return { h, mongo, page, browser, url, link };
}

export async function screenshots(page, open) {
  const dismiss = page.getByRole("button", { name: "Dismiss" });
  for (const button of await dismiss.all()) await button.click().catch(() => {});
  await dismiss.first().waitFor({ state: "detached" });
  const images = {};
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => window.scrollTo(0, 0));
    if (open) await open();
    images[colorScheme] = await page.screenshot({ animations: "disabled" });
    if (open) {
      await page.keyboard.press("Escape");
      await page.locator('[role="dialog"],[role="menu"]').waitFor({ state: "detached" });
    }
  }
  return images;
}
