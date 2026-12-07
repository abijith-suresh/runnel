import { rmSync } from "node:fs";

rmSync("apps/cli/dist", { recursive: true, force: true });
rmSync("apps/cli/tsconfig.tsbuildinfo", { force: true });
rmSync("packages/ui/dist", { recursive: true, force: true });
rmSync("apps/site/dist", { recursive: true, force: true });
rmSync("apps/site/.astro", { recursive: true, force: true });
rmSync("apps/site/dist-screenshots", { recursive: true, force: true });
