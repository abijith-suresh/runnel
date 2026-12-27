import { availableParallelism } from "node:os";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vitest/config";

const { CI } = process.env;

export default defineConfig({
  plugins: [solid()],
  resolve: { conditions: ["browser", "development"] },
  test: {
    // Leave room for checks in other worktrees without raising small machines' defaults.
    maxWorkers: CI || availableParallelism() <= 4 ? undefined : 4,
    environment: "jsdom",
    include: ["test/**/*.test.tsx"],
    setupFiles: ["test/setup.ts"],
  },
});
