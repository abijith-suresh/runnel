import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const policy = fileURLToPath(new URL("./check-changeset.mjs", import.meta.url));
const repo = "abijith-suresh/runnel";
const pending = ".changeset/first-stable-release.md";
const versionPr = { HEAD_REF: "changeset-release/main", HEAD_REPO: repo, BASE_REPO: repo };

// Git hooks export repository-local variables that override a fixture's cwd.
const fixtureEnv = { ...process.env };
const gitLocalEnv = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
for (const key of gitLocalEnv.trim().split("\n")) delete fixtureEnv[key];

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "runnel-changeset-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: fixtureEnv }).trim();
  const write = (path, content) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const commit = () => {
    git("add", "--all");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  write(pending, '---\n"@abijith-suresh/runnel": major\n---\n\nFirst stable release.\n');
  write("apps/cli/package.json", '{"version":"0.0.0"}\n');
  const base = commit();

  function check(head, env = {}) {
    const result = spawnSync(process.execPath, [policy], {
      cwd,
      encoding: "utf8",
      env: { ...fixtureEnv, BASE_SHA: base, HEAD_SHA: head, ...env },
    });
    return { status: result.status, output: result.stderr || result.stdout };
  }
  return { git, write, commit, check };
}

test("docs and site changes pass without a CLI changeset", (t) => {
  const { write, commit, check } = fixture(t);
  write("CONTRIBUTING.md", "Documentation\n");
  write("apps/site/src/index.html", "<title>Runnel</title>\n");
  assert.equal(check(commit()).status, 0);
});

test("CLI test-only changes pass without a changeset", (t) => {
  const { write, commit, check } = fixture(t);
  write("apps/cli/test/server-operations.test.mts", "export {};\n");
  assert.equal(check(commit()).status, 0);
  write("apps/cli/src/server-operations.ts", "export {};\n");
  assert.equal(check(commit()).status, 1);
});

test("bundled UI changes require a valid CLI note in the PR diff", (t) => {
  const { write, commit, check } = fixture(t);
  write("packages/ui/src/theme.css", "html { color: red; }\n");
  assert.equal(check(commit()).status, 1);
  write(".changeset/README.md", "Changesets documentation\n");
  write(".changeset/ui.md", '---\n"@runnel/ui": patch\n---\n\nUpdate the theme.\n');
  assert.equal(check(commit()).status, 1);
  write(".changeset/ui.md", '---\n"@abijith-suresh/runnel": patch\n---\n\nUpdate the theme.\n');
  assert.equal(check(commit()).status, 0);
});

test("the version PR exemption requires the generated branch and files", (t) => {
  const { git, write, commit, check } = fixture(t);
  git("rm", "-q", pending);
  write("apps/cli/package.json", '{"version":"1.0.0"}\n');
  write("apps/cli/CHANGELOG.md", "# Changelog\n\n## 1.0.0\n");
  const version = commit();
  assert.equal(check(version, versionPr).status, 0);
  assert.equal(check(version, { ...versionPr, HEAD_REPO: "fork/runnel" }).status, 1);
  write("apps/cli/src/cli.ts", "export {};\n");
  assert.equal(check(commit(), versionPr).status, 1);
});
