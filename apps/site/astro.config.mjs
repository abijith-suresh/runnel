import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

// A static build with no client framework. The only script is the copy button.
export default defineConfig({
  output: "static",
  trailingSlash: "never",
  build: { format: "file" },
  devToolbar: { enabled: false },
  vite: { plugins: [tailwindcss()] },
});
