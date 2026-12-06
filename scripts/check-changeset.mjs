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
  ({ path }) => cliPaths.test(path) && !path.startsWith("apps/cli/test/")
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
