# runnel — agent brief
Local, agent-first database access through a CLI. MongoDB first.

## The Project
Core promise: A human registers environments and connections once, mostly through a local web UI. Agents discover them with one command and query, aggregate, script and export by name. They never handle a connection string. One light background server owns every database client and also serves the UI. Credentials stay in OS storage. Everything runs locally; the only hosted piece is a marketing site.

Non-negotiables:
- Database credentials decide read/write access; Runnel adds no access modes or approval gates.
- Connection strings never appear in agent-visible output, history, errors, process arguments or script handles.
- Providers plug in behind one interface; no custom query language, script DSL or mongosh emulation.
- MongoDB is the only shipped provider until `0.0.1`; no MCP before then.
- One published package, `@abijith-suresh/runnel`. Dev builds publish from `main` under the `dev` tag.
- Keep the server light: measure memory and latency, don't guess.
- No AI attribution lines in commits, PRs or issues.

Status: early stage, rebuilding toward `0.0.1`. The CLI works end to end against MongoDB with an older model (aliases, CLI-first setup, separate UI process). Nothing has been published to npm.

## Terms
- **Environment**: a named group of connections (`work`, `personal`). Carries no isolation guarantee.
- **Connection**: one registered server or cluster: a name, a provider, one credential in OS storage, and an optional default database.
- **Database**: a database reached through a connection, chosen per command or defaulted. One connection can reach many.
- **Provider**: the module that implements a database type (MongoDB today) behind one interface.
- **Server**: the single background process that owns database clients and serves the CLI and the UI.
- **Catalog**: the local file listing environments and connections. It holds credential references, never credentials.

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
