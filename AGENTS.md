# runnel — agent brief
Local, agent-first database access through a CLI. MongoDB first.

## The Project
Core promise: A human registers environments and connections once, mostly through a local web UI. Agents discover them with one command and query, aggregate, script and export by name. They never handle a connection string. One light background server owns every database client and also serves the UI. Credentials stay in OS storage. Everything runs locally; the only hosted piece is a marketing site.

Non-negotiables:
- Database credentials decide read/write access; Runnel adds no access modes or approval gates.
- Connection strings never appear in agent-visible output, history, errors, process arguments or script handles.
- Providers plug in behind one interface; no custom query language, script DSL or mongosh emulation.
- MongoDB is the only shipped provider until `1.0.0`. No MCP before then.
- One published package, `@abijith-suresh/runnel`. Dev builds publish from `main` under the `dev` tag.
- Every CLI change carries a changeset.
- Keep the server light: measure memory and latency, don't guess.
- No AI attribution lines in commits, PRs or issues.

Status: building toward `1.0.0`. The MongoDB CLI uses the environment → connection → database model. One server owns the database clients and serves the setup UI. Use `@abijith-suresh/runnel@dev` for the published development build.

## Terms
- **Environment**: a named group of connections (`work`, `personal`). Carries no isolation guarantee.
- **Connection**: a named server or cluster with a provider and one credential in OS storage.
- **Database**: a database reached through a connection, chosen per command. One connection can reach many.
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
