import { availableParallelism } from "node:os";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vitest/config";

const { CI } = process.env;

export default defineConfig({
  plugins: [solid()],
  resolve: { conditions: ["browser", "development"] },
  test: {
    // Watch mode defaults to half the CPUs. Only cap workers when that leaves at least four.
    maxWorkers: CI || availableParallelism() < 8 ? undefined : 4,
    environment: "jsdom",
    include: ["test/**/*.test.tsx"],
    setupFiles: ["test/setup.ts"],
  },
});
