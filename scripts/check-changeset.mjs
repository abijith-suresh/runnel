import { execFileSync } from "node:child_process";
import { parseChangesetFile } from "@changesets/parse";

const releasePackage = "@abijith-suresh/runnel";
const cliPaths =
  /^(apps\/cli\/|packages\/ui\/src\/|packages\/ui\/package\.json$|scripts\/(check-lock|tsc)\.mjs$|package(-lock)?\.json$|tsconfig\.base\.json$|mise\.toml$|\.npmrc$)/;
const releaseFiles = new Set([
  "apps/cli/CHANGELOG.md",
  "apps/cli/package.json",
  "package-lock.json",
]);
const bumps = new Set(["patch", "minor", "major"]);

function isChangeset(path) {
  return (
    /^\.changeset\/[^./][^/]*\.md$/.test(path) &&
    !/^\.changeset\/(readme|agents|claude|gemini)\.md$/i.test(path)
  );
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

// The lock entries a user gets when installing the published CLI: its runtime
// dependencies and everything they reach. npm resolves a name from the requiring
// package's location up through its parents' node_modules. Build and test tooling is
// left out; changing it in a manifest is still a CLI path above.
function runtimeEntries(lock) {
  const packages = lock?.packages;
  if (!packages || typeof packages !== "object") return undefined;
  const resolve = (from, name) => {
    let dir = from;
    for (;;) {
      const key = `${dir ? `${dir}/` : ""}node_modules/${name}`;
      if (packages[key]) return key;
      if (!dir) return undefined;
      const parent = dir.lastIndexOf("/node_modules/");
      dir = parent >= 0 ? dir.slice(0, parent) : "";
    }
  };
  const seen = new Map();
  const visit = (key) => {
    const entry = packages[key];
    if (seen.has(key) || !entry) return;
    // npm rewrites dev/optional/peer flags when another workspace starts depending on a
    // package; that does not change what the CLI installs.
    const { dev, optional, devOptional, peer, ...installed } = entry;
    seen.set(key, JSON.stringify(installed));
    if (entry.link) return visit(entry.resolved);
    const names = Object.keys({
      ...entry.dependencies,
      ...entry.optionalDependencies,
      ...entry.peerDependencies,
    });
    for (const name of names) {
      const found = resolve(key, name);
      if (found) visit(found);
    }
  };
  visit("apps/cli");
  return seen;
}

// A lock change that leaves the CLI's runtime packages alone, such as adding the site's
// dependencies, does not change the release.
function lockChangesCli(base, head) {
  const read = (sha) => {
    try {
      return runtimeEntries(JSON.parse(git("show", `${sha}:package-lock.json`)));
    } catch {
      return undefined;
    }
  };
  const before = read(base);
  const after = read(head);
  if (!before || !after || before.size !== after.size) return true;
  for (const [key, entry] of before) if (after.get(key) !== entry) return true;
  return false;
}

function isValidChangeset(head, path) {
  const content = git("show", `${head}:${path}`);
  try {
    const { releases, summary } = parseChangesetFile(content);
    const [release] = releases;
    return (
      releases.length === 1 &&
      release.name === releasePackage &&
      bumps.has(release.type) &&
      summary.trim().length > 0
    );
  } catch {
    return false;
  }
}

const { BASE_SHA, HEAD_SHA, HEAD_REF, HEAD_REPO, BASE_REPO } = process.env;
if (!BASE_SHA || !HEAD_SHA) throw new Error("Set BASE_SHA and HEAD_SHA to the PR commits.");

// With rename detection off, both sides appear as separate paths.
const fields = git("diff", "--name-status", "--no-renames", "-z", `${BASE_SHA}...${HEAD_SHA}`, "--")
  .split("\0")
  .slice(0, -1);
const changes = [];
for (let index = 0; index < fields.length; index += 2) {
  changes.push({ status: fields[index], path: fields[index + 1] });
}

const cliChanges = changes.filter(
  ({ path }) =>
    cliPaths.test(path) &&
    !path.startsWith("apps/cli/test/") &&
    (path !== "package-lock.json" || lockChangesCli(BASE_SHA, HEAD_SHA))
);
const isVersionPr =
  HEAD_REF === "changeset-release/main" &&
  HEAD_REPO &&
  HEAD_REPO === BASE_REPO &&
  changes.some(({ status, path }) => status === "D" && isChangeset(path)) &&
  changes.some(({ status, path }) => status === "M" && path === "apps/cli/package.json") &&
  changes.every(({ status, path }) =>
    status === "D" ? isChangeset(path) : ["A", "M"].includes(status) && releaseFiles.has(path)
  );

if (isVersionPr) {
  console.log("Changeset policy: generated version PR.");
} else if (cliChanges.length === 0) {
  console.log("Changeset policy: no CLI paths changed.");
} else if (
  changes.some(
    ({ status, path }) =>
      ["A", "M"].includes(status) && isChangeset(path) && isValidChangeset(HEAD_SHA, path)
  )
) {
  console.log("Changeset policy: valid CLI changeset.");
} else {
  console.error(
    `Changeset policy: add a changeset for ${releasePackage} with mise exec -- npm run changeset.\n` +
      cliChanges.map(({ path }) => `  ${path}`).join("\n")
  );
  process.exitCode = 1;
}
