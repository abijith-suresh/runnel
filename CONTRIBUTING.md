# Contributing

## Setup

`mise.toml` pins the development Node and npm versions; `packageManager` in the
root `package.json` repeats the npm pin. Use them for development. The published
CLI only needs Node 24.19.0 or newer.

```sh
mise install
mise exec -- npm ci
mise exec -- npm run verify
```

If mise is activated in your shell, drop the `mise exec --` prefix. Commit
`package-lock.json` and do not add a second package manager.

## Layout

The root is a private npm workspace (`apps/*`, `packages/*`). `apps/cli` is the
only published package, `@abijith-suresh/runnel`. Its internal modules live under
`apps/cli/src`:

| Path | What it is |
| --- | --- |
| `src/core/` | Provider-independent target selection. Biome rejects provider imports here. |
| `src/providers/mongodb/` | MongoDB connection parsing and server-owned client pools. |
| `src/` | Catalog, background server, script worker, manager and the `runnel` executable. |
| `ui/` | The browser UI, built on `@runnel/ui` and bundled by Vite into `dist/ui`. The kit is compiled in; the package never imports it. |

`apps/site` is `@runnel/site`, the private marketing site: one static Astro page with
no client framework, styled with the kit's tokens, Tailwind v4 and Geist. The root
`build`, `typecheck` and `test` scripts never touch it, and it is never packed with
the CLI.

`packages/ui` is `@runnel/ui`, the private UI kit that the local UI and the site
build from. It is never published on its own:

| Path | What it is |
| --- | --- |
| `src/tokens.css` | Colours, type, spacing, radius and motion as plain CSS custom properties. Follows the OS by default; `data-theme="dark"` or `"light"` picks one. Needs no Tailwind or Solid. |
| `src/fonts.css` | Geist Sans and Geist Mono (OFL-1.1), Latin subsets, bundled locally. |
| `src/theme.css` | Tailwind v4 entry: maps the tokens to utilities and scans the components. |
| `src/motion.css` | Motion utilities (`rn-press`, `rn-popover`, ...), imported by `theme.css`. [`MOTION.md`](packages/ui/MOTION.md) holds the rules. |
| `src/components/` | Solid 2 components on Kobalte 2. |
| `gallery/` | Every component in both themes: `npm run gallery -w packages/ui`. |

One background server process owns every database client and serves both the
CLI (over local IPC) and the UI (over loopback HTTP). Scripts run in a separate
supervised process. MongoDB gets one client per registered connection, shared
by its databases, and native driver objects never leave the server side; only
JSON crosses IPC. The catalog (schema version 3) holds environments,
connections, credential references and cached database lists, never
credentials.

Use `.js` import specifiers for relative ESM imports. Effect v4 is the effect
system: model fallible work with typed Effects and resource scopes. The official
MongoDB driver stays inside the provider and the worker.

## Commands

| Command | What it does |
| --- | --- |
| `npm run verify` | Format check, lint, one build, typecheck, tests, then one installed-tarball check |
| `npm run build` | Builds the CLI (TypeScript and the bundled UI) |
| `npm run typecheck` | Typechecks source, tests and UI without emitting; build first |
| `npm test` | Runs CLI behavior tests against `dist`; build first |
| `npm run test:scripts` | Tests the repository scripts |
| `npm run pack:check` | Packs the CLI, installs the tarball in a temporary consumer and runs installed checks; build first |
| `npm run lint`, `format`, `format:check` | Biome |
| `npm run clean` | Removes build output and TypeScript caches |
| `npm run test:ui` | Installed manager in Chromium; run `npm exec -- playwright install chromium` once |
| `npm run install:local -- /absolute/new-directory` | Builds and installs the CLI tarball into a new directory |
| `npm run dev -w @runnel/site` | Serves the site locally with reload |
| `npm run build -w @runnel/site`, `check -w @runnel/site` | Builds the site into `apps/site/dist`; `astro check` for types |
| `npm run page-check -w @runnel/site` | After a site build: loads it in Chromium, fails on off-site requests, overflow or clipped commands, writes screenshots |
| `npm run screenshots -w @runnel/site` | Builds and installs the CLI, drives its manager with synthetic data and refreshes the site's UI screenshots (WebP) |
| `npm run check:native-credentials` | Optional OS credential round trip with one synthetic entry |
| `npm run check:mongodb` | Optional installed check against a loopback test MongoDB (`RUNNEL_TEST_MONGODB_PORT`) |
| `npm run check:mongodb-auth` | Optional authenticated MongoDB check using rootless Podman |

`verify` needs no database or credentials and never publishes or installs
anything globally. Run repository scripts through npm so they get npm's entry
point. Locally, `verify`, `test`, `pack:check` and `test:ui` share a per-user
lock and local test/typecheck parallelism is capped at 4; set
`RUNNEL_NO_TEST_LOCK=1` to bypass the lock (`CI` always skips both). Keep
credentials, real URIs, returned documents, catalogs and histories out of the
repository.

Keep detailed cases with the module they test. CLI and packaging checks should
prove commands are wired and shipped, not repeat the unit matrix. Add a
regression test when the suite does not already cover a failure.

## Branches and pull requests

Use `feat/`, `fix/`, `chore/`, `docs/` or `ci/` branches, Conventional Commits,
and a Conventional Commit PR title of at most 72 characters with no trailing
period. Husky runs lint-staged on commit, commitlint on the message, and
`verify` before push; the pre-push hook rejects direct pushes to `main`. Do not
bypass hooks with `--no-verify`.

All changes go through PRs and squash merge. Branch protection requires two
checks: `gate` and `pr-title / Validate title`.

## CI

`.github/workflows/ci.yml` follows the shared
[abijith-suresh/workflows](https://github.com/abijith-suresh/workflows) caller
layout, pinned to a release commit:

- `changes` lists the PR's files and decides whether the CLI changed (`apps/cli/`,
  `scripts/`, root package, lock, TypeScript, Biome, mise and npm config, or
  `ci.yml` itself).
- When it did, `cli-quality` (the shared npm quality workflow running `verify`),
  `cli-windows` (native Windows build, tests, installed-tarball check and native
  credentials), `cli-browser` (installed manager in Chromium on Linux), and
  `cli-minimum-runtime` (dev-built tarball installed and checked with Node
  24.19.0 and npm 11) run.
- `cli` passes when those jobs succeeded, or were skipped because the CLI did not
  change. The shared gate action treats any skipped job as a failure, so the
  gate depends on `cli` rather than on the skippable jobs directly.
- `changes` also decides whether the site changed (`apps/site/`, `packages/ui/`,
  the lock, Biome and mise config, or `ci.yml`). When it did, `site-quality` runs
  Biome over `apps/site`, `astro check`, the site build and `page-check`, which
  loads the page in Chromium in both themes, fails on any off-site request or
  horizontal overflow or a clipped command, and screenshots it. The build and screenshots are uploaded
  as the `site` artifact. `site` turns a skip into success the same way `cli`
  does. CLI jobs never build the site.
- `changeset` runs the shared changeset action, which fails a PR that changes
  the published CLI without a changeset.
  `dependency-review` runs on every PR. The shared `gate` requires these checks,
  `changes`, `cli` and `site` to pass.

`pr-title.yml` calls the shared title check. Dependabot proposes weekly npm and
GitHub Actions updates; `dependabot-auto-merge.yml` auto-merges eligible npm
minor and patch updates once required checks pass, while major npm updates
(with `@types/node` major updates ignored in `.github/dependabot.yml`) and
GitHub Actions pin changes require human review.

## Site on Vercel

The owner creates one Vercel project for the site. The settings live in the
dashboard, so there is no `vercel.json`:

| Setting | Value |
| --- | --- |
| Framework preset | Astro |
| Root directory | `apps/site`, with "Include files outside the root directory" on |
| Install command | `cd ../.. && npm ci --ignore-scripts` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Node.js version | 24.x |
| Ignored build step | `git diff --quiet HEAD^ HEAD -- . ../../packages/ui ../../package-lock.json` |

The ignored build step exits 0, and so skips the deployment, when a commit
touches neither the site, the UI kit nor the lock. The site makes no network
requests for fonts or assets and has no analytics.

To refresh the screenshots after a UI change, install Chromium once
(`npm exec -- playwright install chromium`), run
`npm run screenshots -w @runnel/site`, and commit the changed files in
`apps/site/src/assets/screens`.

## Releases

Run `mise exec -- npm run changeset` and select `@abijith-suresh/runnel`.
Choose patch for a compatible fix, minor for a compatible feature, or major
for a breaking change. Write a short note for CLI users and commit the
generated file under `.changeset/` with your change.

A PR needs a CLI changeset when it changes a shipped file of
`@abijith-suresh/runnel` or of the UI kit it bundles: the patterns in
`changedFilePatterns` in `.changeset/config.json`, relative to each package
(source, `ui/`, `skills/`, the manifest, `LICENSE`, `tsconfig.json`). Tests,
READMEs, root config and the lockfile do not count. Dependabot PRs need no
changeset. If a PR touches those files but ships nothing to users, run
`mise exec -- npm run changeset -- --empty`.
Changesets consumes the notes and updates the CLI version, lockfile and
changelog in its generated Version Packages PR.

The `Publish` workflow runs on pushes to `main`. Both channels use npm trusted
publishing through GitHub OIDC. See the [npm trusted publishing docs](https://docs.npmjs.com/trusted-publishers/).

- **Dev.** When changesets are pending, the workflow builds and tests
  `<pending version>-dev.<YYYYMMDD>.<run number>`. Set `NPM_PUBLISH_DEV=true`
  to publish that tarball under the `dev` tag. You can also run the dev build
  from the Actions tab on `main`.
- **Stable.** Changesets opens or updates `chore(release): version packages`.
  Merge that PR to publish the new version under `latest` and create a GitHub
  Release tagged `v<version>`. The first Version Packages PR targets `1.0.0`.

Dev runs coalesce in their own `dev-build` concurrency group: a running dev
build always finishes, and newer pushes replace any queued run instead of
building every intermediate merge, while the stable `release` job keeps its
queued `publish` group so every push still runs it in order. A final
`failure-issue` job tracks dev-build outages in a single `Dev build is failing
on main` issue (assigned to the repository owner under the `dev-build-failed`
label), commenting on repeat failures and closing it on the next run that
publishes a dev build; skipped, cancelled, or no-op runs neither open nor close
the issue.

Before opening the first Version Packages PR, enable **Allow GitHub Actions to
create and approve pull requests** under Settings → Actions → General →
Workflow permissions. If the generated PR shows **Approve workflows to run**,
click it to start the required checks.

### One-time npm setup

The owner completes [#52](https://github.com/abijith-suresh/runnel/issues/52)
before merging the first Version Packages PR.

1. Make sure you own the `@abijith-suresh` scope on npmjs.com.
2. npm configures trusted publishers on an existing package's settings page, so
   publish once by hand from a clean `main` checkout (skip this if the package
   already exists):

   ```sh
   mise exec -- npm ci
   mise exec -- npm run build
   mise exec -- npm pkg set version=0.0.0-dev.0 --workspace @abijith-suresh/runnel
   cd apps/cli && mise exec -- npm publish --tag dev --access public --ignore-scripts
   git checkout -- package.json
   ```

3. On npmjs.com, open the package, then Settings → Trusted publishing → GitHub
   Actions. Enter `abijith-suresh` for the owner, `runnel` for the repository,
   and `publish.yml` for the workflow filename. Leave Environment blank and
   select **Allow npm publish**.
4. In the GitHub repository, add the Actions variable `NPM_PUBLISH_DEV` with the
   value `true` (Settings → Secrets and variables → Actions → Variables).
5. Run `Publish` from the Actions tab on `main` while changesets are pending.
   Check that `npm view @abijith-suresh/runnel dist-tags` shows the new `dev`
   version and that npmjs.com shows provenance for it.
6. Then, under the package's Settings → Publishing access, choose
   "Require two-factor authentication and disallow tokens". Trusted publishing
   keeps working.

Trusted publishing needs GitHub-hosted runners, npm 11.5.1 or newer, and a
`repository.url` in `apps/cli/package.json` that matches this repository.

## Local testing

Install a local build into a new directory whose parent exists. The installer
packs the CLI, installs the tarball there, keeps the tarball and lockfile so the
install can be rebuilt offline, and checks `runnel --version`.

```sh
runnel_install="$HOME/.local/share/runnel-local"
npm run install:local -- "$runnel_install"
export PATH="$runnel_install/node_modules/.bin:$PATH"
runnel --version
```

The installer refuses existing paths and removes only the directory it created
if it fails. Windows install paths cannot contain `&`, `%`, `^`, `!` or control
characters, because npm's `.cmd` launcher cannot handle them.

To use the compiled CLI directly, run `npm run build` and then
`node apps/cli/dist/cli.js`. After rebuilding, run `runnel server stop` so the
server reloads.

Registering a connection needs native credential storage (see the
[CLI reference](apps/cli/skills/runnel/references/cli.md#setting-up-connections)). Set an absolute
private `RUNNEL_HOME` for an isolated catalog, and run `runnel server stop`
before changing it.

`RUNNEL_TEST_MONGODB_PORT=<port> npm run check:mongodb` installs the tarball in a
temporary consumer and runs it against a local test MongoDB that allows synthetic
databases. It creates random `runnel_check_` databases, synthetic credentials and
a private catalog, then removes them. On WSL, run MongoDB Community in rootless
Podman bound to IPv4 loopback.

`npm run check:mongodb-auth` starts its own authenticated MongoDB in rootless
Podman (`docker.io/mongodb/mongodb-community-server:8.0-ubuntu2204`) and checks
permitted reads, denied writes, BSON precision, truncation, credential rotation,
pool refresh, recovery and history redaction. It needs Podman and unlocked
native credential storage, and cleans up after itself. Abrupt termination of
either check can leave synthetic fixtures behind.

## What the installed checks cover

`pack:check` installs the packed tarball outside the repository and runs the
installed setup, manager HTTP and server lifecycle fixtures. They use
synthetic credential storage and replace MongoDB client I/O, so they never touch
your vault or a database. On Windows they go through the npm `.cmd` launcher.
`test:ui` drives the installed manager in Chromium and prints process, memory
and latency measurements for that runner. None of this proves live MongoDB,
real vault availability or interactive Ctrl+C behavior on a managed laptop.

## Documentation

Each fact has one home. Link to it instead of restating it.

| Document | Reader | Owns |
| --- | --- | --- |
| [Project](README.md) and [npm](apps/cli/README.md) introductions | someone trying Runnel | one task, installation, who handles credentials and how to brief an agent |
| [CLI reference](apps/cli/skills/runnel/references/cli.md) | people and agents looking up details offline | usage, limits and output examples |
| [apps/cli/skills/runnel/SKILL.md](apps/cli/skills/runnel/SKILL.md) | agents, offline | how to work: discovery, targeting, Extended JSON, export, the script contract, recovering from errors |
| this file | contributors | development, CI and releases |

Installed help draws syntax from command definitions. `runnel guide errors` lists
codes from the error registry. Keep those definitions authoritative.

`runnel guide <topic>` prints one `##` section of the skill, so keep its
headings (`Overview`, `Query`, `Scripts`, `Errors`, `Management`) and make
each section make sense alone. The skill must be enough for an agent that has
only the installed package: test changes to it with a fresh agent on a clean
install. Product direction lives in issue
[#43](https://github.com/abijith-suresh/runnel/issues/43).
