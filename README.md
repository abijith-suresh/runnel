# Runnel

Runnel lets coding agents work with your MongoDB databases by name. You
register each connection once. The connection string goes into your OS
keychain, and agents never see it. They list what's registered with one
command, then query, aggregate, export and run scripts against any of it.

Your database user's permissions decide what an agent can read or write.
Runnel adds no gates of its own, so give it a credential with the access you
mean to grant.

Everything runs on your machine. One small background server holds the
database connections and serves a local setup page.

## Install

Runnel needs Node 24.19 or newer. Until `1.0.0` ships, install the latest
build from `main`:

```sh
npm i -g @abijith-suresh/runnel@dev
```

## Set up

```sh
runnel ui
```

This prints a one-time link to a local page. Open it, add a connection with an
environment name (say `work`), paste the connection string and save. Runnel
tests the connection and lists the databases it can reach. Run `runnel ui`
again whenever you want to change something.

## Hand it to an agent

Tell your agent to run `runnel guide`, or load the bundled skill from the path
that `runnel skill path` prints. Then it can work on its own:

```sh
runnel ls                                    # everything registered, in one call
runnel list -e work -d app                   # collections in a database
runnel find orders -e work -d app --limit 5
runnel run report.mjs -e work -d app         # a script with a native driver handle
```

The [CLI reference](apps/cli/README.md) documents every command, flag and
error code. [CONTRIBUTING.md](CONTRIBUTING.md) covers development.

## License

MIT. See [LICENSE](LICENSE).
