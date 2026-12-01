# Runnel

Runnel gives agents named access to MongoDB. A human registers an environment and a hidden
connection string once. Credentials stay in OS storage. Agents discover
connections and select databases by name.

```sh
runnel add local                  # one hidden connection string prompt
runnel ls
runnel find users -e local -d accounts --limit 10
runnel guide                       # offline agent instructions
```

The CLI supports discovery, collection metadata, bounded JSON/EJSON queries and
exports, JavaScript scripts with native database handles, registration management,
and local operation history. A local background server keeps MongoDB pools warm
between commands and hosts the management UI on loopback. Database credentials
govern read and write access. `runnel ui` prints a one-time browser link, and
`--open` opens it.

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

MongoDB pools use one client per registered connection, shared by its databases. Native driver handles stay inside the worker.
Only JSON application values cross IPC.

The CLI uses a user-wide `catalog.json` (`$XDG_CONFIG_HOME/runnel` or
`~/.config/runnel` on Linux; `%APPDATA%/runnel` on Windows; an absolute
`RUNNEL_HOME` overrides it). Schema version 3 stores settings and named
environments. Each environment contains named connections. Each connection records
its provider, a credential reference, cached known databases, and the last
successful refresh time. Environment and
connection names use 1–64 ASCII letters, digits, underscores, or hyphens,
excluding `__proto__`, `constructor`, and `prototype`.

If you have a version 1 or 2 catalog, move it aside and set up again with
`runnel add`. The background server restarts when the CLI version changes.

`runnel config` returns redacted environment and connection metadata and effective settings,
without credentials or secret references. `runnel settings` reads settings;
`runnel settings set` updates validated timeouts/history under the catalog lock.
These reads/writes are offline and never start database work. See the
[settings behavior](apps/cli/README.md#settings) for bounds and application timing.
The background server starts on the first database operation or `runnel ui`.
Pools close after five minutes idle. The server exits after 30 minutes without
work or a browser session by default. Operation
history is on by default in a private file below the catalog directory.

## License

MIT. See [LICENSE](LICENSE).

## Local human manager

Run `runnel ui`, then use the terminal's one-use pairing link within 60 seconds.
`runnel ui --open` explicitly opens it in the default browser. The installed CLI
ships the static assets and fonts; no Vite server or frontend build runs at startup.
The manager shows registrations, settings and server status without reading the
vault or opening a database. Register an environment with only its name and a
hidden URI. Test, discovery and credential replacement are explicit live actions.

Stop manager closes the HTTP listener and revokes browser sessions. Close database
pools interrupts active and queued database work and leaves the manager open.
The next database command can reopen the pools. `runnel server stop` shuts down
both interfaces. See [CLI usage](apps/cli/README.md#local-human-manager) for pairing
and recovery details.
