import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";
import { build as buildUi } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version, dependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const dist = join(root, "dist");
/** Compression, encryption and cloud-login packages the MongoDB driver uses only when present. */
const optional = Object.keys(
  JSON.parse(readFileSync(new URL(import.meta.resolve("mongodb/package.json")), "utf8"))
    .peerDependenciesMeta
);

// Unique per build and the same in every copy of it, so a client knows its own server.
const buildId = `${version}-${crypto.randomUUID()}`;

const packages = new Set();
const collectPackages = {
  name: "collect-packages",
  generateBundle(_options, bundle) {
    for (const chunk of Object.values(bundle)) {
      // Vite lists fonts as assets relative to the UI root, outside the JS module graph.
      const ids =
        chunk.type === "asset"
          ? chunk.originalFileNames.map((file) => resolve(root, "ui", file))
          : chunk.moduleIds;
      // A null byte marks a module that a build plugin made up.
      for (const id of ids) {
        const directory = /^[^\0]*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/.exec(id)?.[0];
        if (directory) packages.add(directory);
      }
    }
  },
};

async function bundle(input) {
  await build({
    input,
    platform: "node",
    external: [...Object.keys(dependencies), ...optional],
    // Reads ~/.pgpass, which Runnel never does.
    resolve: { alias: { pgpass: false } },
    transform: {
      define: { RUNNEL_VERSION: JSON.stringify(version), RUNNEL_BUILD: JSON.stringify(buildId) },
    },
    plugins: [collectPackages],
    output: { dir: dist, format: "es", minify: true, chunkFileNames: "[name]-[hash].js" },
  });
}

rmSync(dist, { recursive: true, force: true });
// The client is its own build, so no shared chunk can slow every command down.
await bundle({ cli: join(root, "src/client/cli.ts") });
await bundle({
  server: join(root, "src/server/main.ts"),
  script: join(root, "src/providers/script.ts"),
});
chmodSync(join(dist, "cli.js"), 0o755);
await buildUi({
  configFile: join(root, "ui/vite.config.ts"),
  plugins: [collectPackages],
  logLevel: "warn",
});

/** `pg-types` has its license, copyright line included, only in the README. */
function licenseText(directory, name) {
  const file = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license", "LICENSE-MIT", "LICENSE-MIT.txt"]
    .map((candidate) => join(directory, candidate))
    .find(existsSync);
  if (file) return readFileSync(file, "utf8").trim();
  const readme = readFileSync(join(directory, "README.md"), "utf8");
  const text = /^## license\s+([\s\S]*?copyright \(c\)[\s\S]*)/im.exec(readme)?.[1];
  if (!text) throw new Error(`${name} ships no license text.`);
  return text.trim();
}
const licenses = [...packages]
  .map((directory) => {
    const { name, version } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    return `${name} ${version}\n\n${licenseText(directory, name)}\n`;
  })
  .sort();
writeFileSync(join(dist, "THIRD-PARTY-LICENSES.txt"), licenses.join("\n---\n\n"));
