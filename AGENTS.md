# runnel — agent brief
Local, agent-first database access through a CLI. MongoDB and Postgres today, more SQL databases next.

## The Project
Core promise: A human adds connections once, mostly in a local web UI, and groups them into environments. Agents discover them with one command and query, script and export by name. They never handle a connection string or a private UI link. One light background server owns every database client and also serves the UI. Credentials stay in OS storage. Everything runs locally; the only hosted piece is a marketing site.

Non-negotiables:
- Database credentials decide read/write access; Runnel adds no access modes or approval gates.
- Connection strings never appear in agent-visible output, history, errors, process arguments or script handles.
- Providers plug in behind one interface; no custom query language, script DSL or mongosh emulation.
- `1.0.0` ships MongoDB, Postgres, MySQL/MariaDB, SQLite and SQL Server. Only MongoDB and Postgres work today; never claim another before it does. No MCP before `1.0.0`.
- One published package, `@abijith-suresh/runnel`. Dev builds publish from `main` under the `dev` tag.
- Every CLI change carries a changeset.
- Keep the server light: measure memory and latency, don't guess.
- No AI attribution lines in commits, PRs or issues.

Status: building toward `1.0.0`. MongoDB works. So does Postgres, except for scripts and browsing. The other SQL databases are being added one by one ([#130](https://github.com/abijith-suresh/runnel/issues/130)). Every provider uses the environment → connection → database model. One server owns the database clients and serves the UI. Use `@abijith-suresh/runnel@dev` for the published development build.

## Terms
- **Environment**: a named group of connections (`work`, `personal`). Carries no isolation guarantee.
- **Connection**: a named server or cluster with a provider and one connection string in OS storage.
- **Connection string**: what a person pastes, and what `connection replace` replaces. "Credentials" is only for the promise that they stay in OS storage.
- **Database**: a database reached through a connection, chosen per command. One connection can reach many. Runnel loads and updates the list itself.
- **Provider**: the module that implements a database type behind one interface. It is a document or a SQL provider, which decides the commands that go with it.
- **Server**: the single background process that owns database clients and serves the CLI and the UI. Users read "Runnel"; "server" is for `runnel server ...` and contributors.
- **Catalog**: the local file listing environments and connections. It holds credential references, never credentials.

## UI
- Ask people only for actions that mean something. Loading, refreshing and checking happen in the background.
- No text that tells the reader nothing: no "OK" labels, scope notes or example hints.
- Use the CLI's plain names everywhere: connection, database, check, replace, remove, history.
- Show real values. Wrap them or say "and 3 more", and never cut one into nonsense.
- Build with the tokens and components in `packages/ui`. No one-off styling.
- Always show the running version, in full for dev builds.

## Issues
Work is tracked in GitHub issues: one spec issue per effort with user stories, and vertical-slice sub-issues with native "blocked by" links. Tickets describe behavior and acceptance criteria, not file paths. Labels: `ready-for-agent`, `ready-for-human`, `owner-review` (the owner reviews the PR), `needs-triage`, `needs-info`.

## Sources of Truth
| Fact | Where |
|---|---|
| Product intent | § The Project (this file) |
| Runtime behavior | code + tests |
| Commands & deps | package.json |
| How to work here | `CONTRIBUTING.md` |
| Commit rules | commitlint.config.mjs |

Code and tests are the authority; this file never overrides executable truth.
