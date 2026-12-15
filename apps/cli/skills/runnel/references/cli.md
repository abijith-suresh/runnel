# Runnel CLI reference

Every `runnel` command, its flags, limits and output. To install Runnel and
register a first connection, start with the
[project README](https://github.com/abijith-suresh/runnel#readme). Agents
should read the [bundled skill](../SKILL.md) first, which
`runnel skill print` prints offline. It covers the working loop, Extended JSON
values and the script contract, and this page doesn't repeat them.

- [Output](#output)
- [Choosing a target](#choosing-a-target)
- [Reading data](#reading-data)
- [Exporting](#exporting)
- [Running scripts](#running-scripts)
- [Setting up connections](#setting-up-connections)
- [Settings](#settings)
- [The background server](#the-background-server)
- [History](#history)
- [Agent skill](#agent-skill)
- [Updating Runnel](#updating-runnel)
- [Error codes](#error-codes)

## Output

Commands that touch the catalog or a database print one JSON envelope on
stdout and exit 0 on success, 1 on failure:

```json
{"ok":true,"data":{"env":"work","db":"app","collections":[{"name":"customers","type":"collection"},{"name":"orders","type":"collection"}],"truncated":false}}
{"ok":false,"error":{"code":"EnvironmentNotFound","message":"The named environment is not configured. Environments: work."}}
```

Usage mistakes (an unknown command or flag, a missing operand) print one line
on stderr, leave stdout empty and exit 1. Runnel checks syntax before it reads
the catalog, starts the server or reads stdin.

```text
Unknown option. Run runnel help find for usage.
```

`runnel help`, `--help`, `--version`, `runnel guide`, `runnel skill print` and
`runnel skill path` print plain text and need no catalog, credentials or
server. `runnel help connection remove` shows help for one action.

A value that starts with a dash needs `--flag=value`. Put `--` before an
operand that starts with a dash. Short flags take `-e work` or `-ework`; `-e=work`
means an environment literally named `=work`.

Some successful results also carry `warning` (for example
`HistoryUnavailable`) and print a line on stderr. The result itself still
stands.

## Choosing a target

```sh
runnel ls            # offline, from the catalog
runnel ls --refresh  # asks every connection for its databases first
```

```json
{"ok":true,"data":{"environments":[{"name":"work","connections":[{"name":"primary","provider":"mongodb","knownDatabases":["admin","app","config","identity","local"],"refreshedAt":"2026-12-06T16:35:35.738Z"}]}]}}
```

`refreshedAt` is the last successful refresh with the current credential, or
`null`. If a refresh fails, that connection keeps its old list and gains
`refreshError.code`. The command still prints the whole tree and exits 1.

Database commands select with `-e/--env`, `-c/--connection` and `-d/--db`.
Each flag is optional only when its level has exactly one choice. For `-d`
that means one cached database other than `admin`, `local` and `config`. An
explicit `-d` must be one of the connection's `knownDatabases`, system
databases included. Errors for a missing or unknown name list the valid ones.

Environment and connection names are 1 to 64 ASCII letters, digits, `_` or
`-`.

The catalog is `catalog.json` in `$XDG_CONFIG_HOME/runnel`, which defaults to
`~/.config/runnel`, on Linux and macOS, and in `%APPDATA%\runnel` on Windows. An absolute `RUNNEL_HOME` replaces that
directory. It holds names and credential references; the credentials live in
OS storage. A catalog from before schema version 3 fails with
`CatalogSetupRequired`: move it aside and register again.

## Reading data

| Command | Returns | Caps |
| --- | --- | --- |
| `list` | collection names and types | 1,000 collections |
| `describe <collection>` | `metadata` and `indexes` | 1,000 indexes, 512 KiB |
| `find <collection>` | `documents` | `--limit` 1 to 1,000 (default 100), 512 KiB |
| `count <collection>` | `count` | none |
| `aggregate <collection>` | `documents` | `--limit` 1 to 1,000 (default 100), 512 KiB |

`aggregate` is MongoDB-only. The others work for any provider.

```sh
runnel find orders -d app --projection '{"total":1,"createdAt":1}' --limit 1 --format json
```

```json
{"ok":true,"data":{"env":"work","db":"app","collection":"orders","format":"json","truncated":true,"truncationReason":"documents","limits":{"documents":1,"bytes":524288},"documents":[{"_id":1,"total":{"$numberDecimal":"5.50"},"createdAt":{"$date":"2026-01-01T00:00:00Z"}}]}}
```

| Flag | Commands | Notes |
| --- | --- | --- |
| `--filter`, `--filter-file` | find, count, export | default `{}` |
| `--projection`, `--projection-file` | find, export | |
| `--sort`, `--sort-file` | find, export | `1` or `-1` per field |
| `--pipeline`, `--pipeline-file` | aggregate | required; an array of stages |
| `--skip` | find, export | 0 to 2,147,483,647 |
| `--limit` | find, aggregate, export | 1 to 1,000 |
| `--format` | describe, find, count, aggregate, export, run | `ejson` (canonical, default) or `json` (relaxed) |

Inputs are JSON or Extended JSON, up to 256 KiB each. Use either the inline
flag or its `-file` twin, not both. A file name of `-` reads stdin, and only
one input per command may do so. Files must be UTF-8. A `$regex` object keeps
its sibling operators; use `$regularExpression` for a BSON regex value.

`truncated: true` means a cap stopped the result; `truncationReason` is
`documents` or `bytes`. A single document over 512 KiB gives an empty,
truncated result. There is no cursor to continue from and no snapshot across
pages.

The driver gets 10 seconds per query, and the server stops a query after 15
seconds of work. Time waiting in the queue is not counted.

## Exporting

`export` takes the `find` flags plus a required `--output`, and writes the
documents to the file as one JSON array followed by a newline. Stdout carries
only the summary:

```json
{"ok":true,"data":{"env":"work","db":"app","collection":"orders","format":"ejson","output":"/home/me/paid.ejson","documents":100,"bytes":24048,"truncated":true,"truncationReason":"documents","limits":{"documents":100,"bytes":524288}}}
```

- `--output` resolves from the current directory and must not exist. Runnel
  refuses existing files, directories and links, including ones created while
  the export runs.
- Runnel writes a private temporary file next to the target and hard-links it
  into place, so the file system must support hard links. A failed save leaves
  nothing at the target. A killed process can leave a `.runnel-export-*.tmp`
  file behind.
- On Linux the file has mode 0600. On Windows it inherits the directory's
  permissions.
- The caps are the same as `find`: 1,000 documents and 512 KiB.

## Running scripts

```sh
runnel run report.mjs -e work -d app --args-file args.json --timeout 2m
runnel run report.mjs -d app -- 2026-01 eu
```

| Flag | Meaning |
| --- | --- |
| `--args <json>`, `--args-file <file>` | plain JSON passed as `args`, default `{}`, up to 256 KiB; `-` reads stdin |
| `-- <words...>` | `args` becomes an array of strings instead |
| `--timeout <duration>` | one integer and one unit: `ms`, `s`, `m` or `h`; `0` disables; at most 2,147,483,547 ms |
| `--format` | encoding of the returned value |

Without `--timeout` the deadline is the `scriptTimeoutMs` setting. The
deadline covers queueing, loading, running and encoding the result. The
returned value appears under `data.value`, up to 512 KiB.

The CLI stays attached while the script runs. On Linux, Ctrl+C
returns `OperationCancelled` and exits 130; SIGTERM exits 143. When a run ends
for any reason, Runnel aborts its `signal`, kills the MongoDB sessions it
opened, closes its clients and stops its thread. Native Windows Ctrl+C has not
been tested.

The script's own contract (`db`, `db.client`, `connect`, `signal`, `bson`,
what to return) is in the [skill's Scripts section](../SKILL.md#scripts),
or run `runnel guide scripts`.

## Setting up connections

### In the browser

```sh
runnel ui          # print a login link
runnel ui --open   # print it and open the default browser
```

```text
Runnel manager: http://127.0.0.1:42125/#pair=919e03cc...
Pair within 60 seconds. Sessions last 15 minutes.
```

The command starts the server if it isn't running, prints the link and exits.
Each link pairs one browser and stops working after 60 seconds or one use.
Treat it as a temporary password. The session lives in that browser tab's
memory for 15 minutes; run `runnel ui` again for a new link.

The UI has four pages:

- Connections, grouped by environment. Add a connection with an environment,
  a connection string and a name. Saving stores the string in OS storage and
  tests it. Each connection has Test, Replace credential, Rename and Remove,
  and shows its known databases. Only the host of a saved string is ever
  shown.
- Browse. Pick a connection and database, list collections, and run a
  read-only find (filter, sort, limit) or count. It uses the same operations
  and limits as the CLI, pages with Previous and Next, says when a page is
  truncated, and shows documents as relaxed EJSON. Browsing isn't recorded in
  history.
- Activity, the operation history.
- Settings, for idle timeouts, history size, theme, server memory and Stop
  server.

The UI listens on `127.0.0.1` only, checks `Host` and `Origin`, and requires
the paired session on every API call. That keeps other browser tabs and other
local users out. It does not protect against software already running as you.

### In a terminal

All of these print a JSON envelope. The ones that ask for a connection string
need an interactive terminal.

| Command | What it does |
| --- | --- |
| `runnel add <env> [-c <name>]` | asks for a connection string at a hidden prompt, then saves it as `primary` or `<name>` without contacting the server |
| `runnel connection test <name> -e <env>` | pings the server and refreshes known databases |
| `runnel connection databases <name> -e <env>` | refreshes known databases only |
| `runnel connection rotate <name> -e <env>` | asks for a replacement string, pings it, then swaps it in |
| `runnel connection remove <name> -e <env>` | removes the connection and its stored credential |
| `runnel environment remove <name>` | removes an environment and its connections |

```json
{"ok":true,"data":{"databases":["admin","app","config","identity","local"],"truncated":false}}
```

The URI scheme picks the provider. Prompt input is capped at 16 KiB, and
Ctrl+C or EOF cancels. On Linux, credential storage needs a session D-Bus and
an unlocked Secret Service keyring such as GNOME Keyring.

Rotation fails if someone changes the connection meanwhile. Work already
running keeps the old credential until it finishes; the next operation uses
the new one. If Runnel saves the change but can't delete the old credential,
the result succeeds with a `SecretCleanupFailed` warning.

Listing databases can fail with `PermissionDenied` even when the credential
can use a database by name.

## Settings

```sh
runnel config                    # catalog tree and settings, no credentials
runnel settings                  # settings, allowed ranges, when each applies
runnel settings set --script-timeout-ms 60000 --history-enabled false
```

| Setting | `settings set` flag | Default | Range | Applies |
| --- | --- | --- | --- | --- |
| `idleTimeoutMs` | `--idle-timeout-ms` | 1,800,000 (30 min) | 0 to 2,147,483,647; 0 never exits | next server start |
| `poolIdleTimeoutMs` | `--pool-idle-timeout-ms` | 300,000 (5 min) | 0 to 2,147,483,647; 0 keeps pools | next server start |
| `scriptTimeoutMs` | `--script-timeout-ms` | 300,000 (5 min) | 0 to 2,147,483,547; 0 no deadline | next `run` without `--timeout` |
| `historyEnabled` | `--history-enabled` | `true` | `true` or `false` | next operation |
| `historyLimit` | UI only | 1,000 | 10 to 1,000 | next operation |
| `theme` | UI only | `system` | | UI |

`settings set` needs at least one flag. It validates every value before it
writes anything and works offline. Neither reading nor writing settings
touches the server or credentials. To apply idle changes at once, run
`runnel server stop`.

## The background server

| Command | What it does |
| --- | --- |
| `runnel server status` | PID, version, memory and worker queue |
| `runnel server reset` | closes pools and restarts the script process; interrupts running and queued work. Fails with `DatabaseTimedOut` if a client does not close within 2 seconds |
| `runnel server stop` | shuts down the server and the UI |
| `runnel server stop --force` | kills a server that doesn't respond |

```json
{"ok":true,"data":{"running":true,"pid":26286,"version":"0.0.0","protocol":2,"rssBytes":81526784,"worker":{"state":"running","active":false,"queued":0}}}
```

Database commands and `runnel ui` start the server. These three commands
don't. It owns one client per connection, shared by that connection's
databases, closes idle pools after `poolIdleTimeoutMs`, and exits after
`idleTimeoutMs` with no commands and no UI session. The script process exits
after 30 idle seconds. After a crash, a reboot or an upgrade, the next command
starts a new server. A request cut off mid-flight is never replayed.

## History

```sh
runnel history
```

```json
{"ok":true,"data":{"entries":[{"timestamp":"2026-12-06T16:35:46.643Z","durationMs":345,"operation":"run","targets":{"env":"work","connection":"primary"},"outcome":{"status":"success"}}]}}
```

Newest first, up to `historyLimit` entries in a private file next to the
catalog, capped at 1 MiB. An entry has the environment and connection names,
the operation, start time, duration including queueing, and the outcome code.
It never has database or collection names, filters, arguments, results,
file names or driver messages. Setup, discovery, server commands and requests
rejected before they reach the server are not recorded. A killed server can
lose the last entry, and an error entry doesn't prove a write didn't happen.

If history can't be written, the result carries `warning: "HistoryUnavailable"`
and keeps its own outcome. A corrupt history file is kept for inspection.

## Agent skill

| Command | What it does |
| --- | --- |
| `runnel skill install` | Installs the bundled skill (the copy inside the installed package) for the coding agents you pick, through the pinned Vercel Skills CLI |
| `runnel skill remove` | Removes it again and forgets the picked agents |
| `runnel skill status [--json]` | Reports whether the files are on disk, the picked agents, whether the copy matches the bundled skill, and the stored preference |
| `runnel skill print` | Prints the bundled `SKILL.md` offline |
| `runnel skill path` | Prints the bundled `SKILL.md` path offline |

In a terminal, `skill install` lets the Skills CLI's own picker choose where
the skill goes; Runnel remembers that choice. Without a terminal it reuses the
remembered agents. The skill is installed for those agents only — it is not
installed for every agent, and not every agent reads the universal
`~/.agents/skills` directory.

`install`, `remove` and `status` accept `--json`. Status JSON is
`{"ok":true,"installed":true,"skillVersion":"1.2.3","cliVersion":"1.2.3","upToDate":true,"preference":{"choice":"installed","version":"1.2.3","at":"2026-12-15T00:00:00.000Z","agents":["claude-code","codex"]},"agents":["claude-code","codex"],"matchesBundled":true,"path":"~/.agents/skills/runnel"}` (`skillVersion` and `upToDate` are `null` when no install was recorded through Runnel; `installed` and `matchesBundled` always come from the files on disk).

The preference lives in `preferences.json` next to `catalog.json` in the
config directory (see [Choosing a target](#choosing-a-target)), separate from
the strict catalog so older Runnel versions can ignore it:

```json
{"skill":{"choice":"installed","version":"1.2.3","at":"2026-12-15T00:00:00.000Z","agents":["claude-code","codex"]}}
```

`install` records `installed` with the CLI version that installed it and the
picked agents; `remove` records `declined` and clears the agents. On the first
interactive run with no preference stored, Runnel asks once whether to install
the skill (you then pick the agents); agents and scripts never see that
prompt. A failed install stores nothing.

## Updating Runnel

```sh
runnel update                 # install the latest release for this channel
runnel update --channel dev   # install the dev channel instead
runnel update --check         # only report installed, available and channel
runnel update --json          # one machine-readable result object
```

The channel defaults to the installed version: a prerelease containing
`-dev.` tracks `dev`, anything else tracks `stable` (`latest` on npm).
`runnel update` only works for a global npm install. It stops the background
server through `runnel server stop`, installs the exact target version with
npm, verifies the new binary (through the installed shim on POSIX, and the
package entry under Node on Windows), refreshes the agent skill
with the new binary when it was installed, and prints `old → new` with the
channel. Other install methods (npx, a local checkout, pnpm, bun, yarn) print
the exact `npm install -g` command to run and exit 1. If the server cannot be
stopped (for example it runs in the foreground), the update is refused before
any files change. If installing or verifying fails after the server stopped,
Runnel checks the previous binary, relaunches the server when it still
answers, and prints the exact recovery command.

Failure codes are distinct: `update-check-failed` (the npm lookup),
`stop-failed`, `install-failed`, `verify-failed`, `no-stable-release`
(a placeholder target, including bare `0.0.0`), `downgrade` (a target older
than the installed version; an explicit `--channel` may request it), and
`unsupported-install`.

```json
{"ok":true,"channel":"stable","from":"1.2.3","to":"1.3.0","updated":true,"skillRefreshed":true}
```

With `--json`, stdout is exactly that object (`code` appears only on failure;
`to` is `null` when refused before a lookup; npm's own output never reaches
stdout). `--check` works for any install method, changes nothing and exits 0
unless the lookup itself fails; it additionally reports `updateAvailable` and
`installMethod`, plus a `note` when an actual update would be refused.

## Error codes

Every `error.code` and `warning` is one of the codes `runnel guide errors`
prints with its default message; the list comes from the CLI itself. All errors
exit 1. The message in an envelope may add detail, such as the valid names for
a target.
