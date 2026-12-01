import { fileURLToPath } from "node:url";
import solid from "@solidjs/vite-plugin";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [solid(), tailwind()],
  build: {
    target: "es2022",
    outDir: fileURLToPath(new URL("../dist/gallery", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
  },
  server: { port: 5299 },
  preview: { port: 5299 },
});
