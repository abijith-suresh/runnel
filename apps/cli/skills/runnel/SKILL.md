---
name: runnel
description: Query, export and script against the user's MongoDB and Postgres databases by name with the runnel CLI. Use it when a task needs data from one of their databases. It never needs a connection string.
---

# Runnel

## Overview

`runnel` reaches the user's databases by name. Connection strings stay in the
operating system's credential storage, and no command shows them. Never ask
for one, and never put one in a command, a file or a script.

Names form a tree: environment, connection, database, then a collection or a
table. Start every session with:

```sh
runnel connection list
```

```json
{"ok":true,"data":{"environments":[{"name":"work","connections":[{"name":"main","provider":"mongodb","databases":["admin","app","config","identity","local"]}]}]}}
```

`provider` decides which commands to use, and `runnel guide query` has them.
`databases` is `null` when Runnel doesn't have the list yet. Carry on: it loads the
list itself when a command needs it.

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
For `-d`, MongoDB's `admin`, `config` and `local` don't count, and neither does
Postgres' `postgres` when there is another database, but you can still name them.
When a flag is missing or wrong, the error lists the names to choose from:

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
no read-only mode and asks for no approval. SQL, scripts, and pipeline stages such
as `$out` and `$merge` can write, so know what a command does before you run it.

`runnel help <command>` lists exact flags. `runnel guide <topic>` prints one
section of this guide: `query`, `scripts`, `errors`, `management` or `all`.

## Query

Look before you query, with the commands for the connection's `provider`. One
that belongs to the other fails and names the command to use.

| To | `mongodb` | `postgres` |
| --- | --- | --- |
| see what is there | `collections` | `tables` |
| see its structure | `describe <collection>` | `describe <table>` |
| read or change data | `find`, `count`, `aggregate` | `query` |
| save a result to a file | `export` | `query --output` |
| do several things in one go | `run` | `run` |

Results hold 100 documents or rows unless you pass `--limit`, which goes up to
1000, and stop at 512 KiB. `data.truncated` is `false` when the result is
complete, or names the limit that cut it short: `"documents"`, `"rows"` or
`"bytes"`. Return fewer fields when you hit the byte limit. Better still, let the
database compute the answer. A limit caps what comes back, not what a statement or
a pipeline writes.

### MongoDB

`describe` returns a collection's options and indexes, but not its fields, so read
a few documents with `find` first.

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

For more than 1000 documents, page with a stable `--sort` and `--skip`, or `$sort`
and `$skip` stages in a pipeline, or use `count` or an aggregation.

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

### Postgres

```sh
runnel tables -c billing
runnel describe '"Order Items"' -c billing
runnel query 'select status, count(*) from orders group by status' -c billing
runnel query -c billing --sql-file late.sql --params '["2026-01-01", 50]'
```

```json
{"ok":true,"data":{"env":"work","connection":"billing","db":"shop","columns":[{"name":"status","type":"text"},{"name":"count","type":"bigint"}],"rows":[["paid","41"],["open","7"]],"truncated":false}}
```

`tables` and `describe` give every name as SQL needs it, with its quotes and, if
it needs one, its schema. Copy names from there into the SQL, and quote the whole
argument for the shell. `describe` returns a table's columns, primary key, foreign
keys, checks and indexes, or a view's columns, with the `values` an enum allows.
Read a few rows before you filter on any other column whose values you don't know.

`query` runs one statement in Postgres' own SQL. Put values in `--params`, a JSON
array for `$1`, `$2` and so on, not into the SQL. A list in it is JSON for a `json`
or `jsonb` parameter and an array otherwise, as in `where id = any($1)`. `--sql-file` and `--params-file`
read files, or stdin for `-`. Prefer a file for SQL with quotes, `$` or a comment
at the start.

Each row is an array in the order of `columns`. A value that JSON can't hold
exactly is a string with Postgres' own text, whatever its size: `bigint`,
`numeric`, dates and times, `bytea` as `\x…`, `NaN`. Times are in UTC. An
`insert`, `update`, `delete` or `merge` that returns no rows has `affected`, the
number of rows it changed.

Every query starts in a clean session and commits by itself. `begin`, `set`
and temporary tables don't carry over, so combine what belongs together in one
statement, for example with `with`, or [write a script](#scripts). For more than 1000 rows, page with `order by`
and a condition on the last key you saw.

`--output <file>` saves the rows to a new file as an array of objects and prints
only a summary. A repeated column name gets a number, such as `id_2`.

## Scripts

Use `runnel run` when the built-in commands can't express the work: several
queries that depend on each other, transactions, data from two databases at once,
whatever their type, or driver methods with no CLI command.

A script is an ES module file (`.mjs` or `.js`) that default-exports an async
function. Runnel calls it with one object:

- `db` is the database you selected with `-e`, `-c` and `-d`. What it can do depends
  on the connection's `provider`: see [MongoDB](#mongodb-scripts) and
  [Postgres](#postgres-scripts).
- `connect({ env, connection, db })` returns the same for any other database,
  chosen by name with the same rule as the CLI flags. Leave out a key only
  when that level has one choice. `connect` doesn't inherit the script's own
  flags. When a name is missing or wrong it throws an error with a `code` such
  as `DatabaseNotFound`.
- `args` is `{}` by default. `--args '<json>'` or `--args-file <file>` passes
  a JSON value. Words after `--` arrive as an array of strings:
  `runnel run s.mjs -d app -- 42 eu` gives `["42","eu"]`.
- `signal` aborts when the run ends. Work that is still going on then is cancelled,
  so `await` every call.

Return plain data, up to 512 KiB. It appears under `data.value`. `undefined` at the
top level becomes `null`. Anything that would silently be dropped or flattened, such
as nested `undefined`, functions, `Set`s, class instances and handles, fails with
`ResultInvalid`. Runnel discards `console.log` output, so return anything you need.

Every run has a time limit. `--timeout` takes one integer and one unit: `500ms`,
`30s`, `5m` or `1h`. Write `150s`, not `2m30s`. `0` means no limit. Without the
flag the user's setting applies, five minutes unless they changed it. The clock
starts once the database is chosen and includes loading the script. When time runs
out, Runnel aborts `signal`, stops the script, ends what it left running in its
databases and returns `ScriptTimedOut`. Ctrl+C cancels the same way.

Every run gets its own process. As with `node script.mjs`, the script runs in
your current directory, so relative file paths resolve from there, and its
imports resolve from the script's own directory. It runs as the user's OS
account with the database user's permissions.

### MongoDB scripts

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

- `db` is the MongoDB Node driver's own `Db`. The usual driver methods work, and take
  `{ signal }`. Runnel wraps it so that connection details such as options, topology
  and credentials read as `undefined`.
- `db.client` is the driver's `MongoClient`, under the same wrapper. Use
  `db.client.startSession()` for sessions and transactions, and
  `db.client.db(name)` for another database on the same connection.
  Transactions need a replica set or sharded cluster.
- `bson` is the driver's BSON library: `new bson.ObjectId(id)`,
  `bson.Long.fromString(s)`, `bson.Decimal128.fromString(s)`. Arguments are
  plain JSON, so build typed values in the script. Pass large integers as
  strings. Only a script that runs on a MongoDB connection gets it.
- The driver returns plain JavaScript numbers. Pass `{ promoteValues: false }` to
  a read when the stored number type matters.

Such a script returns documents, arrays, numbers, strings and BSON values, which
Runnel encodes as EJSON. Cursors fail with `ResultInvalid`, so read them first.

### Postgres scripts

This one copies orders from MongoDB, all or none:

```js
// copy-orders.mjs
export default async function ({ db, connect }) {
  const mongo = await connect({ connection: "main", db: "app" });
  const paid = await mongo.collection("orders").find({ status: "paid" }).toArray();

  const client = await db.connect();
  try {
    await client.query("begin");
    for (const { _id, total, createdAt } of paid)
      await client.query(
        "insert into orders (id, total, created_at) values ($1, $2, $3) on conflict do nothing",
        [_id, total, createdAt]
      );
    await client.query("commit");
  } finally {
    client.release();
  }
  const { rows } = await db.query("select count(*), sum(total) from orders");
  return rows[0];
}
```

```sh
runnel run copy-orders.mjs -c billing -d shop
```

```json
{"ok":true,"data":{"env":"work","connection":"billing","db":"shop","value":{"count":"35","sum":"1204.50"}}}
```

- `db.query(sql, values)` and `db.connect()` work as in the `pg` driver. A result has
  `rows`, `rowCount`, `command` and `fields`. `query` also takes
  `{ text, values, rowMode: "array" }`. There are no callbacks, events, custom types
  or `COPY` with stdin or stdout.
- `db.query` runs each call on its own, so it can't open a transaction. Use one client
  from `db.connect()` for that, for settings, and for many statements in a row, which it
  runs faster. Release it in `finally`. A released client loses its settings and an
  open transaction is rolled back. A database has at most 4 clients at a time, and
  `db.connect()` waits for a free one.
- Values are read as `runnel query` shows them, not as `pg` does: `bigint`, `numeric`,
  dates and times are strings, so nothing is rounded. Two differ: `bytea` is a `Buffer`,
  and `NaN` and infinities in a `real` or `double precision` are numbers. A number in
  `json` that JavaScript would round is an object that can be written back or returned
  as it was, but not calculated with. Select it with `->>` to get a string.
- Parameters work as in `pg`, except where that would change a value. A list is one JSON
  value for `json` and `jsonb`, and a Postgres array for other types. A `Date` is sent in
  UTC. Values from MongoDB work too, on their own or in a document for `jsonb`: an
  `ObjectId` or UUID becomes its text, and a `Long` or `Decimal128` a number with all its
  digits. What JSON has no form for, such as `NaN`, bytes or a `Map` in an object, fails
  with `InputInvalid`, so convert it first.
- A rejected statement throws an error with Postgres' own `message`, its SQLSTATE as
  `code`, and `detail`, `hint`, `position` or `constraint` where there is one. If you
  don't catch it, the command only says `QueryInvalid` or `ConstraintViolated`.
  To see why, catch it and return `error.message`.
- In what the script returns, a `BigInt` becomes a string, a `Date` its ISO text and a
  `Buffer` text like `\x00ff`. `NaN`, infinities and BSON values fail with
  `ResultInvalid`. There is no `--format`.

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
- `QueryInvalid`: the database rejected the query. For SQL, the message is the
  database's own and says where it went wrong. `ConstraintViolated`: a write broke
  the constraint that the message names. From a script, both leave out the
  database's message: catch the error and return its `message` to see it.
- `TableNotFound`: copy the name from `runnel tables`, with its quotes and schema.
- `OperationUnsupported`: this database type doesn't have that command. Use the
  one in the message.
- `ResultInexact`: a number is too large for plain JSON. Leave out `--format json`.
- `ResultTooLarge`: return less, or project fewer fields. `ResultInvalid`: return
  something simpler. With `query`, the statement may still have written.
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

A timeout, a cancellation, `ScriptFailed`, `OutcomeUnknown`, `ResultTooLarge`,
`ResultInvalid` or a lost connection doesn't mean a write failed. It may have gone through, and Runnel never repeats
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
