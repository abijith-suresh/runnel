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
| `src/protocol.ts` | The contract between the server and its clients: operations, results, limits, error codes and the table of providers. |
| `src/client/` | The `runnel` executable. It parses arguments, starts the server when needed, prints replies and opens the browser. Biome keeps Effect, providers and server code out, because every import here costs startup time. |
| `src/server/` | The background server: operations, catalog, credentials, history, database clients, scripts, and the socket and browser endpoints. |
| `src/providers/` | The provider interface, the process that runs scripts (`script.ts`) and a folder per provider. |
| `src/shared/` | Files, framing and paths used on both sides. |
| `ui/` | The browser UI, built on `@runnel/ui`. |
| `scripts/build.mjs` | Bundles the client, the server, the script process and the UI into `dist`, and collects third-party licences. |

`apps/site` is `@runnel/site`, the private marketing site: one static Astro page with
no client framework, styled with the kit's tokens, Tailwind v4 and Geist. It is
never packed with the CLI, so the root `build` leaves it out. `verify` and
`test:e2e` build it.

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

One background server process owns the catalog, credentials, history and every
database client. The terminal reaches it over a private Unix socket or Windows
named pipe, one JSON line each way; the browser reaches the same operations over
loopback HTTP. An operation is named after its command. To add one, declare it in
`protocol.ts` and implement it in `server/operations.ts`, which also says whether
the browser may call it.

To add a database type, give it a row in `PROVIDERS` in `protocol.ts`, which the
server and the browser both read, and its loaders in `providers/index.ts`.
`provider.ts` has the interfaces: one for each kind of database, document or SQL,
and one for the script process. `providers/sql` has what SQL providers share: result
limits, parameters, and the check that keeps the connection string out of the
database's own messages. Everything a driver or a dialect needs stays in the
provider's folder.
`test/providers.test.mts` shows the whole of it with a second provider that only
exists in that test's build. Then check it against the real database: add a
`check:<name>` script, which uses `scripts/containers.mjs` for its images and
cleanup, and add the name to the `database` matrix in `ci.yml`.

- **One server per catalog.** The server holds an exclusive SQLite lock in
  `<home>/server/lock` for its lifetime. The operating system frees it on a crash,
  so there are no stale locks. `server.json` holds the endpoint and a token.
- **Upgrades.** A client that finds a server from another build stops it and starts
  its own. Nothing that was already sent is ever sent again.
- **Clients.** One database client per credential, shared by concurrent operations
  and closed when idle. Replacing a connection string stores a new credential, so
  it gets a new client.
- **Scripts.** Each run forks one process. It receives a credential reference,
  never a connection string, and loads a provider when the script reaches for one of
  its connections. It reports its database sessions so the server can end them
  through the same provider when the process is gone.

Effect is the server's effect system: model fallible work with typed Effects and
resource scopes. Use `.ts` import specifiers. A database driver stays inside its
provider, and only JSON leaves it. `@napi-rs/keyring` is the only runtime
dependency because it is native; everything else is bundled.

## Commands

| Command | What it does |
| --- | --- |
| `npm run verify` | Format check, lint, build, typecheck, tests, the site's checks and build, then `measure` |
| `npm run build` | Builds the CLI and the UI kit gallery |
| `npm run typecheck` | Typechecks source, tests, UI and site without emitting |
| `npm test` | Runs the test suite against `dist`; build first |
| `npm run test:cli -- test/lifecycle.test.mts` | Runs one CLI test file against `dist` under the same local lock |
| `npm run pack:check` | Packs the CLI, installs the tarball globally in a temporary prefix and runs the suite against it; build first |
| `npm run test:platform` | What CI runs on Windows and macOS: build, tests, `pack:check` and `check:native-credentials` |
| `npm run lint`, `format`, `format:check` | Biome |
| `npm run clean` | Removes build output |
| `npm run test:e2e` | The browser UI, then the built site, in Chromium. Writes measurements and screenshots to `test-results`. Build first, and run `npm exec -- playwright install chromium` once |
| `npm run measure` | Startup, server memory and package size; build first. On Linux, CI fails over the budgets; add `-- --enforce` to do the same locally |
| `npm run install:local` | Builds and links this checkout as the global `runnel` |
| `npm run dev -w @runnel/site` | Serves the site locally with reload |
| `npm run build -w @runnel/site`, `typecheck -w @runnel/site` | Builds the site into `apps/site/dist`; `astro check` for types |
| `npm run page-check -w @runnel/site` | After a site build: loads it in Chromium, fails on off-site requests, overflow or clipped commands, writes screenshots |
| `npm run screenshots -w @runnel/site` | Drives the built UI with synthetic data and refreshes the site's UI screenshots (WebP) |
| `npm run check:native-credentials` | Optional OS credential round trip with one synthetic entry. Stopping it midway can leave that entry in your keyring |
| `npm run check:mongodb` | Check against an authenticated MongoDB in rootless Podman. CI runs it on every PR |
| `npm run check:postgres` | Check against Postgres, PgBouncer and CockroachDB in rootless Podman. CI runs it on every PR. Takes about half a minute once the images are here, and needs `openssl` |

For a single CLI regression, build once after changing the source. Pass Node's
test options before the file path, relative to `apps/cli`. Check the output for
the expected test name because an unmatched pattern can exit successfully.

```sh
npm run build -w @abijith-suresh/runnel
npm run test:cli -- --test-name-pattern="twenty cold clients" test/lifecycle.test.mts
```

Before opening a PR, run `verify` and `pack:check`, and `test:e2e` when the UI or
the site changes. CI also checks every database for real, so run its `check:` script
when you change a provider. `verify` needs no database or credentials and never publishes or
installs anything globally. Locally, `verify`, `test`, `test:cli`, `pack:check` and
`test:e2e` take turns across worktrees; set `RUNNEL_NO_TEST_LOCK=1` to skip that. Keep
credentials, real URIs, returned documents, catalogs and histories out of the
repository.

Tests run the built package the way people do. `test/harness.mts` gives each test
a private copy of the package, its own `RUNNEL_HOME`, a stand-in credential store
and stand-in commands that open no browser; `test/mongod.mts` and
`test/postgres.mts` are stand-in databases that speak MongoDB's and Postgres' wire
protocols. Add a regression test when the suite
does not already cover a failure.

## Branches and pull requests

Use `feat/`, `fix/`, `chore/`, `docs/` or `ci/` branches, Conventional Commits,
and a Conventional Commit PR title of at most 72 characters with no trailing
period. Husky runs lint-staged on commit, commitlint on the message, and
`verify` before push; the pre-push hook rejects direct pushes to `main`. Do not
bypass hooks with `--no-verify`.

All changes go through PRs and squash merge. Branch protection requires two
checks: `gate` and `pr-title / Validate title`.

## CI

`.github/workflows/ci.yml` calls the shared CI workflow from
[abijith-suresh/workflows](https://github.com/abijith-suresh/workflows), pinned to a
release commit. It runs this repository's root scripts on every PR:

- `ci / verify` runs `verify`, then `pack:check`.
- `ci / browser (1)` runs `test:e2e` against Chromium in Playwright's container and
  keeps both `test-results` folders for 7 days.
- `ci / windows` and `ci / macos` run `test:platform`.
- `ci / minimum-node` runs `pack:check` on the dev-built tarball with Node 24.19.0
  and the npm that ships with it.
- `ci / changeset` fails a PR that changes the published CLI without a changeset.
- `ci / dependency-review` checks dependency changes.
- `database (mongodb)` and `database (postgres)` are this repository's own jobs. Each
  runs its `check:` script with the runner's rootless Podman.

`gate` fails unless all of them succeeded. Add a check to one of these scripts. A
job that belongs only to this repository goes in `ci.yml` and in the gate's `needs`.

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

The `Publish` workflow runs on pushes to `main` and calls the shared
[npm publishing workflows](https://github.com/abijith-suresh/workflows#publishing-to-npm).
For both channels, a job without write access checks the tarball and a second
job publishes that same file through GitHub OIDC. See the
[npm trusted publishing docs](https://docs.npmjs.com/trusted-publishers/).

- **Dev.** When changesets are pending, the workflow runs `verify`, `build` and
  `pack:check` on `<pending version>-dev.<commit date>.<run number>`. With
  `NPM_PUBLISH_DEV=true` it publishes that tarball under the `dev` tag, unless
  `main` has moved on. You can also run the dev build from the Actions tab on
  `main`.
- **Stable.** Changesets opens or updates `chore(release): version packages`.
  Merge that PR to publish the new version under `latest` and create a GitHub
  Release tagged `@abijith-suresh/runnel@<version>`. The first Version Packages
  PR targets `1.0.0`.

A final `failure-issue` job tracks dev-build outages in a single `Dev build is
failing on main` issue (assigned to the repository owner under the
`dev-build-failed` label), commenting on repeat failures and closing it on the
next run that publishes a dev build; skipped, cancelled, or no-op runs neither
open nor close the issue.

Before opening the first Version Packages PR, enable **Allow GitHub Actions to
create and approve pull requests** under Settings → Actions → General →
Workflow permissions. If the generated PR shows **Approve workflows to run**,
click it to start the required checks. With the `RELEASE_TOKEN` secret, a
fine-grained token that can write contents and pull requests, they start by
themselves.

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

`npm run install:local` links this checkout as the global `runnel`. After a
rebuild, the next command replaces the running server. To go back to the
published version, install it again.

Adding a connection needs native credential storage (see the
[CLI reference](apps/cli/skills/runnel/references/cli.md#setting-up-connections)).
Set an absolute `RUNNEL_HOME` for an isolated catalog; each one gets its own
server.

`npm run check:mongodb` starts its own MongoDB in rootless Podman and checks permitted
and denied access, exact integers, a replaced connection string, a transaction and
a cancelled query. It uses the stand-in credential store and removes its container.

`npm run check:postgres` does the same for Postgres 17 with and without TLS,
Postgres 11, PgBouncer in transaction mode and CockroachDB, in one pod. It covers
exploring, exact values, permissions, cancelling, and `sslmode` and `channel_binding`
against `psql` itself, which runs in one of the containers.

The image versions are pinned in `scripts/check-mongodb.mjs` and
`scripts/postgres-servers.mjs`. The first run downloads them from Docker Hub, trying
each download up to three times; checks are never retried. Containers are removed
also when a check fails or you stop it, and the images stay for the next run.

## Documentation

Each fact has one home. Link to it instead of restating it.

| Document | Reader | Owns |
| --- | --- | --- |
| [Project](README.md) and [npm](apps/cli/README.md) introductions | someone trying Runnel | one task, installation, who handles credentials and how to brief an agent |
| [CLI reference](apps/cli/skills/runnel/references/cli.md) | people and agents looking up details offline | usage, limits and output examples |
| [apps/cli/skills/runnel/SKILL.md](apps/cli/skills/runnel/SKILL.md) | agents, offline | how to work: finding and choosing connections, Extended JSON, export, the script contract, recovering from errors |
| this file | contributors | development, CI and releases |

Installed help draws syntax from command definitions. `runnel guide errors` lists
codes from the error registry. Keep those definitions authoritative.

`runnel guide <topic>` prints one `##` section of the skill, so keep its
headings (`Overview`, `Query`, `Scripts`, `Errors`, `Management`) and make
each section make sense alone. The skill must be enough for an agent that has
only the installed package: test changes to it with a fresh agent on a clean
install. Product direction lives in issue
[#43](https://github.com/abijith-suresh/runnel/issues/43).
