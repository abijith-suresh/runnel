// Refreshes the UI screenshots on the site from the installed-UI browser check.
//
//   npm run screenshots -w @runnel/site
//
// Runs `npm run test:ui` at the repository root with RUNNEL_UI_SCREENSHOT pointing at a
// temporary directory, then crops the chosen desktop captures and writes them as WebP to
// src/assets/screens. Needs Chromium: `npm exec -- playwright install chromium`.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const site = resolve(fileURLToPath(import.meta.url), "../..");
const root = resolve(site, "../..");
const out = join(site, "src/assets/screens");
// Screen name from ui-browser-check.mjs, and the region kept from its 1280x800 capture.
const screens = {
  connections: { width: 1280, height: 260 },
  connection: { width: 1280, height: 312 },
  "add-connection": { width: 940, height: 444 },
};

const temporary = mkdtempSync(join(tmpdir(), "runnel-site-shots-"));
try {
  const run = spawnSync("npm", ["run", "test:ui"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, RUNNEL_UI_SCREENSHOT: join(temporary, "ui.png") },
  });
  if (run.status !== 0) process.exit(run.status ?? 1);
  for (const [name, { width, height }] of Object.entries(screens))
    for (const theme of ["dark", "light"]) {
      const target = join(out, `${name}-${theme}.webp`);
      await sharp(join(temporary, `ui-${name}-${theme}-1280.png`))
        .extract({ left: 0, top: 0, width, height })
        .webp({ quality: 88, effort: 6, smartSubsample: true })
        .toFile(target);
      process.stdout.write(`${target}\n`);
    }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
