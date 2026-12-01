import { fileURLToPath } from "node:url";
import solid from "@solidjs/vite-plugin";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

// The kit is bundled into dist/ui; the published package never imports @runnel/ui.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [solid(), tailwind()],
  resolve: { dedupe: ["solid-js", "@solidjs/web"] },
  build: {
    target: "es2022",
    outDir: fileURLToPath(new URL("../dist/ui", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
