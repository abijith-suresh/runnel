---
name: runnel
description: Query, export and script against the user's MongoDB databases by name with the runnel CLI. Use it when a task needs data from one of their databases. It never needs a connection string.
---

# Runnel

## Overview

`runnel` reaches the user's databases by name. Connection strings stay in the
operating system's credential storage, and no command shows them. Never ask
for one, and never put one in a command, a file or a script.

Names form a tree: environment, connection, database, collection. Start every
session with:

```sh
runnel connection list
```

```json
{"ok":true,"data":{"environments":[{"name":"work","connections":[{"name":"main","provider":"mongodb","databases":["admin","app","config","identity","local"]}]}]}}
```

`databases` is `null` when Runnel doesn't have the list yet. Carry on: it loads
the list itself when a command needs it.

If `environments` is empty, or the connection the user means isn't there, tell
them you're opening Runnel and run `runnel ui`. It opens in their browser, where
they choose Add connection and paste the connection string themselves. If the
command fails, ask them to run `runnel ui` in their own terminal. Its link is
private, so never use `--print` or ask for the link. When they're done, run
`runnel connection list` again.

Match the user's words to these names. If several fit, ask which one they mean.
If a date such as "yesterday" depends on a time zone that neither the request
nor the project settles, ask about that too.

Commands that use a database take `-e <environment>`, `-c <connection>` and
`-d <database>`. Leave a flag out only when its level has exactly one choice.
For `-d`, the system databases `admin`, `config` and `local` don't count, but
you can still name them. When a flag is missing or wrong, the error lists the
names to choose from:

```json
{"ok":false,"error":{"code":"DatabaseRequired","message":"Choose a database with -d or --db. Databases: \"app\", \"identity\"."}}
```

A database created since the list was loaded works too: just name it with `-d`.
Environment names such as `sandbox` promise nothing about isolation.

Each database command prints one JSON object on stdout. Read `ok` first. Success
has the result under `data`. Failure has `code` and `message` under `error`, and
exits 1. When a result has `data.truncated` and it isn't `false`, a limit cut
the result short. A mistyped command or flag prints one line on stderr instead
and leaves stdout empty.

The database user's permissions decide what you can read and write. Runnel adds
no read-only mode and asks for no approval. Scripts, and pipeline stages such as
`$out` and `$merge`, can write, so know what a command does before you run it.

`runnel help <command>` lists exact flags. `runnel guide <topic>` prints one
section of this guide: `query`, `scripts`, `errors`, `management` or `all`.

## Query

Look before you query. `collections` names the collections in a database, and
`describe` returns one collection's options and indexes. Neither lists the
fields, so read a few documents with `find` first.

```sh
runnel collections -d app
runnel describe orders -d app
runnel find orders -d app --limit 5
runnel count accounts -d identity --filter '{"role":"admin"}'
runnel aggregate orders -d app --pipeline-file revenue.json
```

```json
{"ok":true,"data":{"env":"work","connection":"main","db":"identity","collection":"accounts","count":5}}
```

Queries return nothing, not an error, for a collection that doesn't exist.
Confirm the name with `collections` before you report an empty `find` or a zero
`count` as a finding.

`--filter`, `--projection`, `--sort` and `--pipeline` take MongoDB's own JSON
syntax, with Extended JSON wrappers for typed values. Each has a `-file` twin,
and `-` as the file name reads stdin. Files avoid shell quoting trouble, so
prefer them for anything with `$`. A pipeline is an array of stages.

Results are canonical Extended JSON (EJSON) unless you pass `--format json`.
Values keep their BSON type in a wrapper: `{"$numberInt":"3"}`,
`{"$numberLong":"9007199254740993"}`, `{"$numberDecimal":"15.50"}`,
`{"$oid":"..."}`, `{"$date":{"$numberLong":"1704067200000"}}`. The string inside
is the value. Use the same wrappers in filters to match exact values, for
example `{"seq":{"$gte":{"$numberLong":"9007199254740993"}}}`. `--format json`
gives plainer numbers, but fails with `ResultInexact` rather than round a 64-bit
integer that JavaScript can't hold.

`find`, `aggregate` and `export` return 100 documents unless you pass `--limit`,
which goes up to 1000. A result also stops at 512 KiB. `data.truncated` is
`false` when the result is complete, or `"documents"` or `"bytes"` for the limit
that cut it short. Project fewer fields when you hit the byte limit. For more
than 1000 documents, page with a stable `--sort` and `--skip`, or `$sort` and
`$skip` stages in a pipeline, or let the database compute the answer with
`count` or an aggregation. A limit caps what comes back, not what a pipeline
writes.

### Export

`export` takes the same flags as `find` plus `--output`, and writes the
documents to a new file as one array instead of printing them:

```sh
runnel export orders -d app --filter '{"status":"paid"}' --sort '{"_id":1}' --output paid-orders.ejson
```

```json
{"ok":true,"data":{"env":"work","connection":"main","db":"app","collection":"orders","format":"ejson","truncated":"documents","output":"/home/me/paid-orders.ejson","documents":100,"bytes":16680}}
```

The file must not exist yet, and its folder must. The extension doesn't pick the
format; `--format` does. The same limits apply, so check `truncated`. Above, the
default limit of 100 cut the export short: run it again with `--limit 1000` and
a new file name, and past 1000 documents export in pages with `--skip`. An
export is not a backup.

## Scripts

Use `runnel run` when the built-in commands can't express the work: several
queries that depend on each other, data from two databases at once, sessions
and transactions, or driver methods with no CLI command.

A script is an ES module file (`.mjs` or `.js`) that default-exports an async
function. Runnel calls it with one object:

```js
// admins.mjs
export default async function ({ db, args, connect, signal, bson }) {
  const identity = await connect({ db: "identity" });
  const admins = await identity
    .collection("accounts")
    .find({ role: args.role }, { projection: { customerId: 1 }, signal })
    .toArray();

  const session = db.client.startSession();
  try {
    return await session.withTransaction(async () => {
      const orders = await db
        .collection("orders")
        .countDocuments({ customerId: { $in: admins.map((a) => a.customerId) } }, { session, signal });
      return { admins: admins.length, orders };
    });
  } finally {
    await session.endSession();
  }
}
```

```sh
runnel run admins.mjs -d app --args '{"role":"admin"}' --timeout 30s
```

```json
{"ok":true,"data":{"env":"work","connection":"main","db":"app","format":"ejson","value":{"admins":{"$numberInt":"5"},"orders":{"$numberInt":"35"}}}}
```

- `db` is the MongoDB Node driver's own `Db` for the database you selected
  with `-e`, `-c` and `-d`. The usual driver methods work. Runnel wraps
  it so that connection details such as options, topology and credentials read
  as `undefined`.
- `db.client` is the driver's `MongoClient`, under the same wrapper. Use
  `db.client.startSession()` for sessions and transactions, and
  `db.client.db(name)` for another database on the same connection.
  Transactions need a replica set or sharded cluster.
- `connect({ env, connection, db })` returns a `Db` for any other database,
  chosen by name with the same rule as the CLI flags. Leave out a key only
  when that level has one choice. `connect` doesn't inherit the script's own
  flags. When a name is missing or wrong it throws an error with a `code` such
  as `DatabaseNotFound`.
- `args` is `{}` by default. `--args '<json>'` or `--args-file <file>` passes
  a JSON value. Words after `--` arrive as an array of strings:
  `runnel run s.mjs -d app -- 42 eu` gives `["42","eu"]`.
- `bson` is the driver's BSON library: `new bson.ObjectId(id)`,
  `bson.Long.fromString(s)`, `bson.Decimal128.fromString(s)`. Arguments are
  plain JSON, so build typed values in the script. Pass large integers as
  strings.
- The driver returns plain JavaScript numbers. Pass `{ promoteValues: false }` to
  a read when the stored number type matters.
- `signal` aborts when the run ends. Pass it to driver calls as `{ signal }`.

Return plain data: documents, arrays, numbers, strings and BSON values. Runnel
encodes it as EJSON under `data.value`, up to 512 KiB. `undefined` at the top
level becomes `null`. Anything EJSON would silently drop or flatten, such as
nested `undefined`, functions, `Set`s, class instances, cursors and handles,
fails with `ResultInvalid`. Runnel discards `console.log` output, so return
anything you need.

Every run has a time limit. `--timeout` takes one integer and one unit: `500ms`,
`30s`, `5m` or `1h`. Write `150s`, not `2m30s`. `0` means no limit. Without the
flag the user's setting applies, five minutes unless they changed it. The clock
starts once the database is chosen and includes loading the script. When time runs out, Runnel aborts `signal`, stops
the script, ends its database sessions and returns `ScriptTimedOut`. Ctrl+C
cancels the same way.

Every run gets its own process. As with `node script.mjs`, the script runs in
your current directory, so relative file paths resolve from there, and its
imports resolve from the script's own directory. It runs as the user's OS
account with the database user's permissions.

## Errors

Read `error.code`, fix that cause, then try again. The message usually says what
to do.

- `EnvironmentRequired`, `ConnectionRequired`, `DatabaseRequired`,
  `EnvironmentNotFound`, `ConnectionNotFound`, `DatabaseNotFound`: pick a name
  from the message. If there are no connections yet, run `runnel ui` and ask
  the user to add one. If the connection has no databases yet, ask the user which
  name to use. If it says the database user can't list databases, ask for the
  database name and pass it with `-d`.
- `InputInvalid`: a name, a value or the JSON is malformed. Check the quoting, or
  move the JSON to a file. `InputTooLarge`: a command takes at most 1 MiB of
  input.
- `QueryInvalid`: MongoDB rejected an operator or a value.
- `ResultInexact`: a number is too large for plain JSON. Leave out `--format json`.
- `ResultTooLarge`: return less, or project fewer fields.
- `OutputExists`: choose a new `--output` file name.
- `ScriptTimedOut`: raise `--timeout`, or do less per run. `DatabaseTimedOut`:
  other commands stop after 15 seconds, so narrow the query or use a script.
- `ScriptInvalid`: the module didn't load or has no default-exported function.
  `ScriptFailed`: the function threw. Runnel hides the thrown message, so return
  values instead of throwing while you debug.
- `DatabaseUnavailable`: Runnel can't reach the database. Try once more, then
  tell the user. A VPN, a firewall or a stopped database are common causes.
- `PermissionDenied`: the database user isn't allowed to do this. Tell the user,
  and don't look for another way in.
- `AuthenticationFailed`, `CredentialNotFound`: the saved connection string no
  longer works or is gone. Run `runnel ui` and ask the user to choose Replace
  connection string for that connection.
- `CredentialStoreUnavailable`: ask the user to unlock their keychain or keyring.
- `TerminalRequired`: only the user can do this. Ask them to run the command in
  their own terminal.

A timeout, a cancellation, `ScriptFailed`, `OutcomeUnknown` or a lost connection
doesn't mean a write failed. It may have gone through, and Runnel never repeats
it. Before you run anything that writes a second time, query the data to see
what happened. `runnel history` shows recent commands and how they ended, without
their arguments or results.

## Management

The user sets up connections, and you use them. When they want to add, rename or
remove one, or replace its connection string, run `runnel ui`. It opens Runnel in
their browser. If it fails, ask them to run it in their own terminal. The link it
uses is private, so never use `--print` or ask for the link.

`runnel connection add` and `runnel connection replace` do the same in a terminal.
They ask for the connection string at a hidden prompt, so only the user can run
them.

These only read, so run them when they help:

```sh
runnel databases -e work -c main  # connect and list the databases
runnel history                    # recent commands, newest first
runnel config list                # settings, such as the script time limit
runnel server status              # whether Runnel is running
```

Run these only when the user asks for the change:

```sh
runnel connection rename main primary -e work
runnel connection remove main -e work
runnel environment rename work office
runnel environment remove work
runnel config set script-timeout 10m
runnel server stop
```

`environment remove` also removes the environment's connections and their
connection strings. `server stop` cancels every command that is running, not
only yours.

Runnel starts when a command needs it and stops after 30 idle minutes. After an
upgrade or a crash, the next command starts it again.

See the [CLI reference](references/cli.md) for every limit, flag and output.
