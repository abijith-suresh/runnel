# Runnel CLI reference

Limits, flags and output of every `runnel` command. To install Runnel and
register a first connection, start with the
[project README](https://github.com/abijith-suresh/runnel#readme). Agents
should read the [skill](../SKILL.md) first, which `runnel guide all` prints
offline. It covers the working loop, Extended JSON values and the script
contract, and this page doesn't repeat them.

- [Output](#output)
- [Choosing a target](#choosing-a-target)
- [Reading data](#reading-data)
- [Exporting](#exporting)
- [Running scripts](#running-scripts)
- [Setting up connections](#setting-up-connections)
- [Settings](#settings)
- [The background server](#the-background-server)
- [History](#history)
- [Error codes](#error-codes)

## Output

Commands print one JSON envelope on stdout and exit 0 on success, 1 on failure:

```json
{"ok":true,"data":{"env":"work","connection":"primary","db":"app","collections":[{"name":"customers","type":"collection"},{"name":"orders","type":"collection"}],"truncated":false}}
{"ok":false,"error":{"code":"EnvironmentNotFound","message":"The environment is not configured. Environments: work."}}
```

Usage mistakes (an unknown command or flag, a missing argument) print one line
on stderr, leave stdout empty and exit 1. They never repeat what was typed, in
case it was a credential.

```text
Unknown option. Run runnel help find for usage.
```

`runnel help`, `--version` and `runnel guide` print plain text and work without
the server. `runnel ui` prints its link as plain text. `runnel help connection
remove` shows help for one action.

A value that starts with a dash needs `--flag=value`. Short flags take
`-e work` or `-ework`; `-e=work` means an environment literally named `=work`.

A successful result can also carry a `warning` with a code and a message, which
is repeated on stderr. The result itself still stands.

## Choosing a target

```sh
runnel ls            # from the catalog
runnel ls --refresh  # asks every connection for its databases first
```

```json
{"ok":true,"data":{"environments":[{"name":"work","connections":[{"name":"primary","provider":"mongodb","knownDatabases":["admin","app","config","identity","local"],"refreshedAt":"2026-12-06T16:35:35.738Z"}]}]}}
```

`refreshedAt` is the last successful refresh with the current credential, or
`null`. If a connection can't be refreshed, it keeps its old list and gains a
`refreshError` with a code and a message; the command still succeeds.

Database commands select with `-e/--env`, `-c/--connection` and `-d/--db`.
Each flag is optional only when its level has exactly one choice. For `-d`
that means one known database other than `admin`, `local` and `config`. An
explicit `-d` must be one of the connection's `knownDatabases`, system
databases included. Errors for a missing or unknown name list the valid ones.

Environment and connection names are 1 to 64 ASCII letters, digits, `_` or
`-`.

The catalog is `catalog.json` in `$XDG_CONFIG_HOME/runnel`, which defaults to
`~/.config/runnel`, on Linux and macOS, and in `%APPDATA%\runnel` on Windows.
An absolute `RUNNEL_HOME` replaces that directory. The catalog holds names and
credential references; the credentials live in OS storage. A damaged catalog, or
one from another version, fails with `CatalogInvalid` and is left as it is.

## Reading data

| Command | Returns | Caps |
| --- | --- | --- |
| `list` | `collections`, with names and types | 1,000 collections |
| `describe <collection>` | `metadata` and `indexes` | 1,000 indexes, 512 KiB |
| `find <collection>` | `documents` | `--limit` 1 to 1,000 (default 100), 512 KiB |
| `count <collection>` | `count`, a number | none |
| `aggregate <collection>` | `documents` | `--limit` 1 to 1,000 (default 100), 512 KiB |

```sh
runnel find orders -d app --projection '{"total":1,"createdAt":1}' --limit 1 --format json
```

```json
{"ok":true,"data":{"env":"work","connection":"primary","db":"app","collection":"orders","format":"json","documents":[{"_id":1,"total":{"$numberDecimal":"5.50"},"createdAt":{"$date":"2026-01-01T00:00:00Z"}}],"truncated":"documents"}}
```

| Flag | Commands | Notes |
| --- | --- | --- |
| `--filter`, `--filter-file` | find, count, export | default `{}` |
| `--projection`, `--projection-file` | find, export | |
| `--sort`, `--sort-file` | find, export | `1` or `-1` per field |
| `--pipeline`, `--pipeline-file` | aggregate | required; an array of stages |
| `--skip` | find, export | 0 to 2,147,483,647 |
| `--limit` | find, aggregate, export | 1 to 1,000 |
| `--format` | describe, find, aggregate, export, run | `ejson` (canonical, default) or `json` (relaxed) |

Inputs are JSON or Extended JSON, at most 1 MiB per command. Use either the
inline flag or its `-file` twin, not both. A file name of `-` reads stdin, and
only one input per command may do so. Files must be UTF-8. A `$regex` object
keeps its sibling operators; use `$regularExpression` for a BSON regex value.

`truncated` is `false`, `"documents"` or `"bytes"`. A single document over
512 KiB gives an empty, truncated result. There is no cursor to continue from
and no snapshot across pages.

These commands stop after 15 seconds with `DatabaseTimedOut`. Up to 16 run at
the same time; more wait their turn.

## Exporting

`export` takes the `find` flags plus a required `--output`, and writes the
documents to the file as one JSON array followed by a newline. Stdout carries
only the summary:

```json
{"ok":true,"data":{"env":"work","connection":"primary","db":"app","collection":"orders","format":"ejson","truncated":"documents","output":"/home/me/paid.ejson","documents":100,"bytes":24048}}
```

- `--output` resolves from the current directory and must not exist. Runnel
  refuses existing files, directories and links, including ones created while
  the export runs.
- Runnel writes a private temporary file next to the target and hard-links it
  into place, so the file system must support hard links. A failed export leaves
  nothing at the target. A killed one can leave a `.runnel-*.tmp` file behind.
- On Linux and macOS the file has mode 0600. On Windows it inherits the
  directory's permissions.
- The caps are the same as `find`: 1,000 documents and 512 KiB.

## Running scripts

```sh
runnel run report.mjs -e work -d app --args-file args.json --timeout 2m
runnel run report.mjs -d app -- 2026-01 eu
```

| Flag | Meaning |
| --- | --- |
| `--args <json>`, `--args-file <file>` | plain JSON passed as `args`, default `{}`; `-` reads stdin |
| `-- <words...>` | `args` becomes an array of strings instead |
| `--timeout <duration>` | one integer and one unit: `ms`, `s`, `m` or `h`; `0` disables; at most 2,147,483,547 ms |
| `--format` | encoding of the returned value |

Without `--timeout` the deadline is the `scriptTimeoutMs` setting. It covers
waiting, loading, running and encoding the result. The returned value appears
under `data.value`, up to 512 KiB. Each script gets its own process; four can
run at once and more wait their turn.

The CLI stays attached while the script runs. Ctrl+C exits 130 and SIGTERM
exits 143. When a run ends for any reason, Runnel aborts its `signal`, stops
its process and ends the MongoDB sessions it opened, even if the script is
blocked in a loop.

The script's own contract (`db`, `db.client`, `connect`, `signal`, `bson`,
what to return) is in the [skill's Scripts section](../SKILL.md#scripts),
or run `runnel guide scripts`.

## Setting up connections

### In the browser

```sh
runnel ui          # print a login link
runnel ui --open   # also open it in the default browser
```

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
- Settings, for timeouts, history size, theme, server memory and Stop server.

The UI listens on `127.0.0.1` only, checks `Host` and `Origin`, and requires
the paired session on every API call. That keeps other browser tabs and other
local users out. It does not protect against software already running as you.

### In a terminal

`add` and `connection rotate` ask for a connection string at a hidden prompt, so
they need an interactive terminal.

| Command | What it does |
| --- | --- |
| `runnel add <env> [-c <name>]` | saves a connection as `primary` or `<name>` without contacting the database |
| `runnel connection test <name> -e <env>` | connects and refreshes known databases |
| `runnel connection rotate <name> -e <env>` | checks a replacement string, then swaps it in |
| `runnel connection remove <name> -e <env>` | removes the connection and its stored credential |
| `runnel environment remove <name>` | removes an environment, its connections and their credentials |

```json
{"ok":true,"data":{"databases":["admin","app","config","identity","local"],"truncated":false}}
```

The URI scheme picks the provider. A connection string can have at most 16 KiB,
or about 1,280 characters in Windows Credential Manager. Ctrl+C or EOF cancels.
On Linux, credential storage needs a session D-Bus and an unlocked Secret
Service keyring such as GNOME Keyring.

Rotation fails with `ConnectionChanged` if someone changes the connection
meanwhile. Work already running keeps the old credential until it finishes; the
next operation uses the new one. If Runnel saves the change but can't delete the
old credential, the result succeeds with a `CredentialLeftBehind` warning.

Listing databases can fail with `PermissionDenied` even when the credential
can use a database by name.

## Settings

```sh
runnel settings
runnel settings set --script-timeout-ms 60000 --history-enabled false
```

| Setting | `settings set` flag | Default | Range | Applies |
| --- | --- | --- | --- | --- |
| `idleTimeoutMs` | `--idle-timeout-ms` | 1,800,000 (30 min) | 0 to 2,147,483,647; 0 never exits | next server start |
| `poolIdleTimeoutMs` | `--pool-idle-timeout-ms` | 300,000 (5 min) | 0 to 2,147,483,647; 0 keeps clients | next server start |
| `scriptTimeoutMs` | `--script-timeout-ms` | 300,000 (5 min) | 0 to 2,147,483,547; 0 no deadline | next `run` without `--timeout` |
| `historyEnabled` | `--history-enabled` | `true` | `true` or `false` | next operation |
| `historyLimit` | `--history-limit` | 1,000 | 10 to 1,000 | next operation |
| `theme` | `--theme` | `system` | `system`, `light` or `dark` | UI |

`settings set` needs at least one flag, changes everything or nothing, and prints
the resulting settings. To apply idle changes at once, run `runnel server stop`.

## The background server

| Command | What it does |
| --- | --- |
| `runnel server status` | PID, version, memory and the number of operations running |
| `runnel server stop` | cancels running work and stops the server and the UI |

```json
{"ok":true,"data":{"running":true,"pid":26286,"version":"1.0.0","rssBytes":58888192,"active":0}}
```

Every other command except `help`, `guide` and `--version` starts the server when
it isn't running. The server reads and writes the catalog, history and
credentials, and owns one client per credential, shared by that connection's
databases. It closes clients that were idle for `poolIdleTimeoutMs` and exits after
`idleTimeoutMs` with no commands and no UI session. After a crash, a reboot or
an upgrade, the next command starts a new server. If the old one is still working,
that command waits up to 15 seconds and then fails with `Busy`. A request cut off mid-flight
fails with `OutcomeUnknown` and is never replayed.

## History

```sh
runnel history
```

```json
{"ok":true,"data":{"entries":[{"operation":"run","env":"work","connection":"primary","timestamp":"2026-12-06T16:35:46.643Z","durationMs":345}]}}
```

Newest first, up to `historyLimit` entries from `history.jsonl`, a private file
next to the catalog. An entry has the operation, environment and connection
names, start time, duration including waiting, and the `error` code if it
failed. It never has database or collection names, filters, arguments, results,
file names or driver messages. An export is recorded as `find`. Setup,
discovery and server commands are not recorded. A killed server can lose the
last entry, and an error entry doesn't prove a write didn't happen. If history
can't be written, the operation still succeeds.

## Error codes

Every `error.code` is one of the codes `runnel guide errors` prints with its
default message; the list comes from the CLI itself. All errors exit 1. The
message in an envelope may add detail, such as the valid names for a target.
