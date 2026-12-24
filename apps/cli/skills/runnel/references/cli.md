# Runnel CLI reference

Every `runnel` command with its flags, limits and output. To install Runnel and
add a first connection, start with the
[project README](https://github.com/abijith-suresh/runnel#readme). Agents should
read the [skill](../SKILL.md) first, which `runnel guide all` prints offline. It
covers how to work, Extended JSON values and what a script receives and returns.

- [Output](#output)
- [Choosing a connection and database](#choosing-a-connection-and-database)
- [Querying](#querying)
- [Saving to a file](#saving-to-a-file)
- [Running scripts](#running-scripts)
- [Setting up connections](#setting-up-connections)
- [Settings](#settings)
- [History](#history)
- [Starting and stopping](#starting-and-stopping)
- [Files](#files)
- [Error codes](#error-codes)

## Output

Commands print one JSON object on stdout and exit 0 on success, 1 on failure:

```json
{"ok":true,"data":{"env":"work","connection":"main","db":"app","collections":[{"name":"customers","type":"collection"},{"name":"orders","type":"collection"}],"truncated":false}}
{"ok":false,"error":{"code":"EnvironmentNotFound","message":"There is no environment with that name. Environments: work."}}
```

A successful result can also carry a `warning` with a code and a message. The
message is repeated on stderr.

Usage mistakes (an unknown command or flag, a missing argument) print one line
on stderr, leave stdout empty and exit 1. They never repeat what was typed, in
case it was a connection string.

```text
Unknown option. Run runnel help find for usage.
```

`runnel help` (`-h`, `--help`), `runnel guide`, `runnel ui` and `runnel --version`
(`-v`) print plain text. `runnel help connection remove` shows help for one action.

A value that starts with a dash needs `--flag=value`. Short flags take
`-e work` or `-ework`, but not `-e=work`.

## Choosing a connection and database

| Command | What it does |
| --- | --- |
| `runnel connection list` | lists environments, connections and databases without connecting |
| `runnel databases` | connects to one connection and lists its databases, up to 1,000 |

```json
{"ok":true,"data":{"environments":[{"name":"work","connections":[{"name":"main","provider":"mongodb","databases":["admin","app","config","identity","local"]}]}]}}
{"ok":true,"data":{"env":"work","connection":"main","databases":["admin","app","config","identity","local"],"truncated":false}}
```

In `connection list`, `databases` holds the names last seen. It is `null` when
Runnel hasn't loaded them, or when the database user can't list them.

| Flag | Notes |
| --- | --- |
| `-e`, `--env` | the environment |
| `-c`, `--connection` | the connection |
| `-d`, `--db` | the database; not for `databases` |

Leave out a flag when its level has exactly one choice. For `-d`, MongoDB's
`admin`, `config` and `local` don't count. Neither do Postgres' `postgres`, unless
it is the only one, and the databases that Amazon RDS, Google Cloud SQL and Azure
keep for themselves. Errors for a missing or unknown name list the valid ones.

Runnel keeps the database list up to date by itself. If it has no list yet, or
`-d` names a database that isn't in it, it asks the connection once before it
decides. If the database user can't list databases, `-d` is used as given.

## Querying

`connection list` shows each connection's `provider`, which decides its commands.
Another provider's command fails with `OperationUnsupported` and names the one to
use. [`run`](#running-scripts) works with all of them.

### MongoDB

| Command | Returns | Limits |
| --- | --- | --- |
| `collections` | `collections`, with names and types | 1,000 collections |
| `describe <collection>` | `metadata` and `indexes` | 1,000 indexes, 512 KiB |
| `find <collection>` | `documents` | `--limit` documents, 512 KiB |
| `count <collection>` | `count`, a number | none |
| `aggregate <collection>` | `documents` | `--limit` documents, 512 KiB |

```sh
runnel find orders -d app --projection '{"total":1,"createdAt":1}' --limit 1 --format json
```

```json
{"ok":true,"data":{"env":"work","connection":"main","db":"app","collection":"orders","format":"json","documents":[{"_id":1,"total":{"$numberDecimal":"5.50"},"createdAt":{"$date":"2026-01-01T00:00:00Z"}}],"truncated":"documents"}}
```

| Flag | Commands | Notes |
| --- | --- | --- |
| `--filter`, `--filter-file` | find, count, export | default `{}` |
| `--projection`, `--projection-file` | find, export | |
| `--sort`, `--sort-file` | find, export | `1` or `-1` per field |
| `--pipeline`, `--pipeline-file` | aggregate | required; an array of stages |
| `--limit` | find, aggregate, export | 1 to 1,000, default 100 |
| `--skip` | find, export | 0 to 2,147,483,647, default 0 |
| `--format` | describe, find, aggregate, export, run | `ejson` (canonical, default) or `json` (relaxed) |

Inputs are JSON or Extended JSON. A `$regex` object keeps its sibling operators;
use `$regularExpression` for a BSON regex value.

### Postgres

| Command | Returns | Limits |
| --- | --- | --- |
| `tables` | `tables`, with names and types, views included | 1,000 tables |
| `describe <table>` | `columns`, `primaryKey`, `foreignKeys`, `checks` and `indexes` | 1 MiB |
| `query <sql>` | `columns` and `rows`, or `affected` | `--limit` rows, 512 KiB |

```sh
runnel describe orders -c billing
runnel query 'select id, total from orders where status = $1' --params '["paid"]' --limit 1 -c billing
```

```json
{"ok":true,"data":{"env":"work","connection":"billing","db":"shop","table":"orders","type":"table","columns":[{"name":"id","type":"bigint","nullable":false,"default":"generated always as identity"},{"name":"customer_id","type":"bigint","nullable":false,"default":null},{"name":"status","type":"text","nullable":false,"default":"'open'::text"},{"name":"total","type":"numeric(10,2)","nullable":true,"default":null}],"primaryKey":["id"],"foreignKeys":[{"name":"orders_customer_id_fkey","columns":["customer_id"],"references":{"table":"customers","columns":["id"]}}],"checks":[{"name":"orders_total_check","definition":"CHECK (total >= 0::numeric)"}],"indexes":[{"name":"orders_open","columns":["customer_id"],"unique":false,"where":"status = 'open'::text"}]}}
{"ok":true,"data":{"env":"work","connection":"billing","db":"shop","columns":[{"name":"id","type":"bigint"},{"name":"total","type":"numeric(10,2)"}],"rows":[["1","19.90"]],"truncated":"rows"}}
{"ok":false,"error":{"code":"QueryInvalid","message":"column \"totl\" does not exist (line 1, column 12: totl from orders). Perhaps you meant to reference the column \"orders.total\"."}}
```

| Flag | Notes |
| --- | --- |
| `--sql-file` | reads the SQL from a file, instead of `<sql>` |
| `--params`, `--params-file` | a JSON array with a value for each of `$1`, `$2` and so on |
| `--limit` | 1 to 1,000, default 100 |
| `--output` | [saves the rows](#saving-to-a-file) to a new file |

- Names in `tables` and `describe` are written as in SQL, with quotes where they
  need them and with a schema where the search path doesn't find them. `describe`
  takes them the same way. Partitions are left out in favor of their table. A column
  of an enum type also has `values`, in the enum's order.
- `query` takes one statement and sends it as it is. Two are refused, and neither
  runs. So are `copy` with stdin or stdout, and a statement that leaves a
  transaction open.
- A limit doesn't stop a statement's writes: `insert … returning` with `--limit 1`
  still inserts every row. The rows can also be stored when their result fails with
  `ResultTooLarge` or `ResultInvalid`. A single row can have at most 16 MiB.
- `affected` counts the rows that an `insert`, `update`, `delete` or `merge` changed.
  Other statements without rows don't have it.
- In `--params`, a list is one JSON value for a `json` or `jsonb` parameter, and a
  Postgres array for any other type. For `jsonb[]`, each item of the list is one JSON
  value. `null` is always SQL's `NULL`, in a Postgres array too.
- `smallint`, `integer`, `real`, `double precision`, `boolean`, `json` and `jsonb`
  become JSON, and so do arrays of any type. Everything else is a string with
  Postgres' own text, such as `bigint`, `numeric`, dates, `bytea` and enums, and so
  are `NaN` and infinities. The type decides, never the value. Numbers inside
  `jsonb` keep all their digits.
- Every statement starts in a clean session with times in UTC. Behind PgBouncer in
  transaction mode, a `set` can still reach another client of PgBouncer, as it does
  from `psql`.
- A message about rejected SQL is Postgres' own. If it contains a part of the
  connection string, a general one replaces it.

CockroachDB and other databases that speak Postgres' protocol work the same way as
far as they match Postgres. Runnel is tested with Postgres 11 and 17 and
CockroachDB 25.4.

### Inputs and limits

Inputs are at most 1 MiB per command. Use either the inline flag or its `-file`
twin, not both. A file name of `-` reads stdin, and only one input per command may
do so. Files must be UTF-8.

For documents, rows and indexes, `truncated` is `false`, or `"documents"`, `"rows"`
or `"bytes"` for the limit that cut the result short. For `databases`,
`collections` and `tables` it is `true` or `false`. A single document or row over
512 KiB gives an empty, truncated result. There is no cursor to continue from and
no snapshot across pages.

These commands stop after 15 seconds with `DatabaseTimedOut`. Up to 16 run at
the same time, and more wait their turn.

## Saving to a file

`export` takes the `find` flags plus a required `--output`, and writes the
documents to the file as one JSON array followed by a newline. `query --output`
does the same with rows, as objects with the column names as keys. A repeated name
gets a number, such as `id_2`. Stdout carries only a summary: what was queried,
`truncated`, the `output` path, and how many `documents` or `rows` and `bytes` it
wrote. For `query` it also has the `columns`, under the names in the file.

- `--output` resolves from the current directory and must not exist. Runnel
  refuses existing files, directories and links, including ones created while
  the command runs.
- Runnel writes a private temporary file next to the new one and hard-links it
  into place, so the file system must support hard links. A failed command leaves
  no file. A killed one can leave a `.runnel-*.tmp` file behind.
- On Linux and macOS the file has mode 0600. On Windows it inherits the
  directory's permissions.
- The limits are the same as without a file.

## Running scripts

```sh
runnel run report.mjs -e work -d app --args-file args.json --timeout 2m
runnel run report.mjs -d app -- 2026-01 eu
```

| Flag | Meaning |
| --- | --- |
| `--args <json>`, `--args-file <file>` | plain JSON passed as `args`, default `{}`; `-` reads stdin |
| `-- <words...>` | `args` becomes an array of strings instead |
| `--timeout <duration>` | one integer and one unit: `ms`, `s`, `m` or `h`; `0` means no limit; at most `596h` |
| `--format` | encoding of the returned value, for MongoDB connections |

Without `--timeout` the [`script-timeout`](#settings) setting applies. The time
starts once the database is chosen, and covers waiting, loading, running and
encoding the result. The returned value appears under `data.value`, up to 512
KiB. Each script gets its own process. Four can run at once, and more wait their
turn.

Ctrl+C exits 130 and SIGTERM exits 143. When a run ends for any reason, Runnel
aborts its `signal`, stops its process and ends what it left running in its
databases, even if the script is blocked in a loop or its connection was removed.
In MongoDB these are the sessions it opened. In Postgres they are the statement that
is running and any open transaction. To find them, Runnel puts a comment such as
`/*runnel-6c9b54c7-c8d0-48f5-b60d-91e23861f06a*/` in front of each statement of a
script, which you also see in the database's logs. If a script crashes, rather than
being cancelled or out of time, while the database has no free connection for its
user, a running statement can still finish.

What a script receives and may return is in the
[skill's Scripts section](../SKILL.md#scripts), or run `runnel guide scripts`.

## Setting up connections

### In the browser

```sh
runnel ui
```

This opens Runnel in the default browser. The link it opens is private: it works
once, within 5 minutes. The browser then stays connected, in every tab, until
Runnel stops. Several browsers can be connected at once.

If no browser opens, the command fails with `TerminalRequired` and doesn't show
the link. A person can then run `runnel ui --print`, which prints it instead of
opening it, and only works in a terminal.

- **Connections** lists every connection with its host and databases. Add,
  rename and remove connections and environments here, and replace connection
  strings. A saved connection string is never shown again, only its host.
- **Browse** finds and counts documents. It can't change data, and it isn't
  recorded in history. It doesn't show Postgres tables yet.
- **History** shows recent commands.
- **Settings** has the theme, the script time limit, history and when an idle
  Runnel stops.

The UI listens on `127.0.0.1` only and shows data only to browsers that opened a
private link. That keeps other websites and other users of the computer out. It
does not protect against software already running as you.

### In a terminal

| Command | What it does |
| --- | --- |
| `runnel connection add <name> -e <env>` | connects, then saves the connection |
| `runnel connection replace <name> -e <env>` | connects with a new connection string, then replaces the saved one |
| `runnel connection rename <name> <new-name> -e <env>` | renames a connection |
| `runnel connection remove <name> -e <env>` | removes a connection and its connection string |
| `runnel environment rename <name> <new-name>` | renames an environment |
| `runnel environment remove <name>` | removes an environment, its connections and their connection strings |

```json
{"ok":true,"data":{"env":"work","connection":"main","provider":"mongodb","databases":["admin","app","config","identity","local"]}}
```

`connection add` prints the result above. The others print the names they
changed.

`add` and `replace` ask for the connection string at a hidden prompt, so they
need an interactive terminal. Ctrl+C cancels. If Runnel can't connect, it changes
nothing. `connection add --offline` saves without connecting. Adding to an
environment that doesn't exist creates it.

Environment and connection names are 1 to 64 ASCII letters, digits, `_` or `-`.
A connection string starts with `mongodb://`, `mongodb+srv://`, `postgres://` or
`postgresql://` and can have at most 16 KiB, or about 1,280 characters in Windows
Credential Manager. On Linux,
credential storage needs a session D-Bus and an unlocked Secret Service keyring
such as GNOME Keyring.

A Postgres connection string means what it does in `psql`: `sslmode`,
`sslrootcert`, `sslcert`, `sslkey`, `sslpassword`, `channel_binding`, `options`, and
`host` with a socket directory. Certificate files need absolute paths, and there can
be only one host. With `sslmode=verify-full` and no root certificate, Runnel trusts the usual
certificate authorities, where `psql` gives up. `PG*` variables and `~/.pgpass` are
never read. Runnel refuses `require_auth`, `requirepeer`, `gssencmode=require`,
`service` and any other parameter that asks for protection it doesn't know, and
ignores the rest. If a certificate doesn't work with channel binding, Runnel connects
over TLS without it, unless the string has `channel_binding=require`. Name a database in the connection
string if the user can't open `postgres` or one with their own name.

Commands already running finish with the old connection string; the next one uses
the new one. If someone else changes the connection while `replace` is checking,
it fails with `ConnectionChanged`. If Runnel saves a change but can't delete the
old connection string, the result succeeds with a `CredentialLeftBehind` warning.

## Settings

| Command | What it does |
| --- | --- |
| `runnel config list` | shows every setting |
| `runnel config get <key>` | shows one setting |
| `runnel config set <key> <value>` | changes one setting, at once |

```json
{"ok":true,"data":{"theme":"system","history":true,"history-limit":1000,"script-timeout":"5m","idle-timeout":"30m","pool-idle-timeout":"5m"}}
```

`get` and `set` print the one key in the same shape.

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `theme` | `system`, `light`, `dark` | `system` | the colors of the UI |
| `history` | `true`, `false` | `true` | whether to keep a history of commands |
| `history-limit` | 10 to 1,000 | 1,000 | how many commands to keep |
| `script-timeout` | duration | `5m` | the time limit for `run` without `--timeout`; `0` means none |
| `idle-timeout` | duration | `30m` | when an unused Runnel stops; `0` keeps it running |
| `pool-idle-timeout` | duration | `5m` | when an unused database client closes; `0` keeps it open |

A duration is one integer and one unit, `ms`, `s`, `m` or `h`, at most `596h`.

## History

```sh
runnel history
```

```json
{"ok":true,"data":{"entries":[{"operation":"run","env":"work","connection":"main","timestamp":"2026-12-22T14:15:44.325Z","durationMs":100},{"operation":"find","env":"work","connection":"main","timestamp":"2026-12-22T14:15:44.231Z","durationMs":2,"error":"ResultInexact"}]}}
```

Newest first, up to `history-limit` entries. An entry has the command, the
environment and connection names if they were found, the start time, the
duration including waiting, and the `error` code if it failed. It never has
database, collection or table names, SQL, filters, arguments, results or file names.

`databases`, `collections`, `tables`, `describe`, `find`, `count`, `aggregate`,
`query` and `run` are recorded. An export is recorded as `find`. If Runnel is killed, the last entry can
be lost. If history can't be written, the command still succeeds.

## Starting and stopping

| Command | What it does |
| --- | --- |
| `runnel server status` | shows the process, version, memory and number of running commands |
| `runnel server stop` | cancels running commands and stops Runnel and the UI |

```json
{"ok":true,"data":{"running":true,"pid":151889,"version":"1.0.0","rssBytes":85098496,"active":0}}
```

Runnel runs in the background so that commands share database clients. The first
command that needs it starts it. It stops after `idle-timeout` without commands
and without a visible UI tab.

After a crash, a reboot or an upgrade, the next command starts it again. If the
old version is still working after an upgrade, that command waits up to 15
seconds and then fails with `Busy`. A command cut off midway fails with
`OutcomeUnknown` and is never repeated.

## Files

Runnel keeps its files in `$XDG_CONFIG_HOME/runnel` on Linux and macOS, which
defaults to `~/.config/runnel`, and in `%APPDATA%\runnel` on Windows. An absolute
`RUNNEL_HOME` replaces that directory. Each directory has its own connections and
its own running Runnel.

- `catalog.json` holds the settings, names and hosts, with references to the
  connection strings in the operating system's credential storage. If it is
  damaged or its format is unknown, commands fail with `CatalogInvalid` and
  leave it as it is.
- `history.jsonl` holds the history.

## Error codes

`runnel guide errors` prints every `error.code` with its default message. The
message in a result can add detail, such as the valid names.
