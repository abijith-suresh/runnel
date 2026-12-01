# Runnel

Runnel gives agents named access to MongoDB. A human registers an environment and a hidden
connection URI once. Agents choose physical databases at operation time; optional
aliases still work. Credentials stay in OS storage; agents use the
names without handling connection strings.

```sh
runnel setup --env local           # one hidden URI prompt in a terminal
runnel databases -e local
runnel find users -e local -d accounts --limit 10
runnel guide                       # offline agent instructions
```

The CLI supports discovery, collection metadata, bounded JSON/EJSON queries and
exports, JavaScript scripts with native database handles, registration management,
and local operation history. A detached local daemon keeps the worker and its
MongoDB pools alive between commands. Database-user permissions govern all work;
Runnel adds no read/write approval gate. `runnel ui` starts a foreground loopback management page using bundled Solid/Vite assets. `--open` opts into browser opening. MCP and other providers are planned.

See [CLI usage](apps/cli/README.md) for commands and limits,
[contributing](CONTRIBUTING.md) for local installation and development, and
[agent trials](AGENT_TRIALS.md) for observed usability and remaining limitations.

## Install

Development builds are published from `main` under the npm `dev` tag, once npm
publishing is set up ([#52](https://github.com/abijith-suresh/runnel/issues/52)).
Runnel needs Node 24.19.0 or newer.

```sh
npm install --global @abijith-suresh/runnel@dev
```

There is no stable release yet. `0.0.1` will be the first.

## Development

Use the Node and npm versions pinned in `mise.toml`, then run:

```sh
npm ci
npm run verify
```

`verify` checks formatting and lint, builds once, typechecks, runs the tests,
and installs the packed tarball in a temporary directory to check the installed
CLI. It needs no database or credentials. See [contributing](CONTRIBUTING.md)
for the workflow and how dev builds are published.

## Architecture

The repository is an npm workspace. `apps/cli` is the only published package,
`@abijith-suresh/runnel` (bare `runnel` is taken on npm). Inside it,
`src/core` holds provider-independent target selection and
`src/providers/mongodb` holds the MongoDB connection parsing and pools. Biome
rejects provider imports in core.

MongoDB pools use one client per registered connection. Aliases share a client;
independent registrations do not. Native driver handles stay inside the worker.
Only JSON application values cross IPC.

The CLI uses a user-wide `catalog.json` (`$XDG_CONFIG_HOME/runnel` or
`~/.config/runnel` on Linux; `%APPDATA%/runnel` on Windows; an absolute
`RUNNEL_HOME` overrides it). Schema version 2 requires `settings.idleTimeoutMs`,
`settings.scriptTimeoutMs`, and `environments`. Each environment holds
`connections`, optional `defaultConnection`, and optional named `databases`
represented by an empty mapping when no aliases are needed. Connections contain
provider, a `keyring:runnel/<id>` secret reference, and an optional
`defaultDatabase` from the URI path. `authSource` never selects the target database.
No credential is stored in the file. Environment, connection and alias names use
1-64 ASCII letters, digits, underscores, or hyphens, excluding `__proto__`,
`constructor`, and `prototype`. Physical database names may contain Unicode and
are validated against MongoDB's cross-platform restrictions and 63-byte limit.

Version 1 catalogs remain readable with their original alias selection behavior.
Reads never rewrite them or infer defaults. The next catalog mutation atomically
writes version 2 under the catalog lock, preserving aliases, settings and secret
references. Older Runnel binaries reject version 2 rather than discard its fields;
unknown future versions also fail closed. After this upgrade, use a version 2
compatible CLI. Stop the old daemon before switching installations. Downgrading
the catalog in place is unsupported.

`runnel config` returns redacted connection/alias metadata and effective settings,
without credentials or secret references. `runnel settings` reads settings;
`runnel settings set` updates validated timeouts/history under the catalog lock.
These reads/writes are offline and never start database work. See the
[settings behavior](apps/cli/README.md#settings) for bounds and application timing.
A detached local daemon starts on the first database operation and supervises
one worker with warm connection pools; five minutes of
inactivity shuts it down while active or queued work prevents it. Operation
history is on by default in a private file below the catalog directory.

## License

MIT. See [LICENSE](LICENSE).

## Local human manager

Run `runnel ui`, then use the terminal's one-use pairing link within 60 seconds.
`runnel ui --open` explicitly opens it in the default browser. The installed CLI
ships the static assets and fonts; no Vite server or frontend build runs at startup.
The manager shows registrations, settings and daemon status without reading the
vault or opening a database. Register an environment with only its name and a
hidden URI. Test, discovery and credential replacement are explicit live actions.

The foreground manager is one additional Node process. Database work still uses
the existing daemon and worker, so an active manager plus database worker uses
three backend processes. Stop manager leaves the database daemon alone; Stop
database daemon interrupts its work without replay. The manager expires after
30 minutes without human management actions. Read/status polling extends neither
that timeout nor the database daemon's default five-minute idle timeout. See
[CLI usage](apps/cli/README.md#local-human-manager) for pairing, security and lifecycle details.

Normal daemon idle shutdown, stop and reset ask the owned worker to close its
clients over private IPC. The supervisor waits up to two seconds for cleanup,
then escalates if needed and observes actual child exit. A close acknowledgement
alone is not an exit guarantee. Cancellation, active deadlines and broken workers
use forceful termination, so interrupted database writes can have unknown outcomes
and are never replayed.
