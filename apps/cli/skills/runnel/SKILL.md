---
name: runnel
description: Query, export and script against the user's MongoDB databases by name through the Runnel CLI, without ever handling a connection string.
---

# Runnel

## Overview

Use the installed `runnel help <command>` for syntax. Reach databases by name.
Runnel keeps every connection string in OS credential storage and never shows
it to you. Don't ask for one, and don't put one in a command, file or script.

Names form a tree: environment, then connection, then database, then
collection. Start every session with:

```sh
runnel ls
```

```json
{"ok":true,"data":{"environments":[{"name":"work","connections":[{"name":"primary","provider":"mongodb","knownDatabases":["admin","app","config","identity","local"],"refreshedAt":"2026-12-06T16:35:35.738Z"}]}]}}
```

If the inventory is empty, stop and ask the person to run `runnel ui` themselves.
They enter credentials on the local page. Repeat `runnel ls` after setup.
Resolve the requested environment, connection and database by name. Ask about
ambiguous matches before querying. For relative dates such as “yesterday”,
confirm the time zone if the request and project leave it open. For a count
by status, aggregate on the server and return the requested counts only.

Every database command takes `-e <environment>`, `-c <connection>` and
`-d <database>`. Leave a flag off only when there is exactly one choice at
that level. For `-d` that count ignores `admin`, `local` and `config`, but
you can still name any of them explicitly. When a flag is missing or wrong, the error
lists the valid names, so you can fix the command without another `ls`:

```json
{"ok":false,"error":{"code":"DatabaseRequired","message":"Specify a database with -d or --db. Known databases: \"app\", \"identity\"."}}
```

One connection often reaches several databases. Switch between them with
`-d`; nothing else changes. `-d` accepts only names in `knownDatabases`, so
if the database you need is missing or the list is empty, run
`runnel ls --refresh` and look again.
Environment names such as `sandbox` promise nothing about isolation.

Each database command prints one JSON object on stdout. Read `ok` first.
Success puts the result under `data`; failure puts `code` and `message` under
`error` and exits 1. Bounded results carry `data.truncated`. When it is true,
you have part of the answer, and `data.truncationReason` says whether the
document cap or the byte cap stopped it. A mistyped command or flag prints a
usage line on stderr instead, with empty stdout.

The database user's permissions decide what you can read and write. Runnel
adds no read-only mode and no approval step. Aggregation stages such as `$out`
and `$merge` and scripts can write, so check what a command does before you
run it.

`runnel <command> --help` lists exact flags. `runnel guide <topic>` prints
one section of this file: `query`, `scripts`, `errors`, `management` or `all`.
`runnel skill path` prints where this file is installed. `runnel skill install`
installs it for the coding agents the user picks there (and `runnel skill status`
reports them);
`runnel update` updates the CLI and refreshes an installed skill. You should
not need `--help` for everyday work: the commands and flags above are complete.

## Query

Look before you query. `list` names the collections in a database and
`describe` returns a collection's options and indexes. Neither infers a
schema, so sample documents with `find` to learn field names and types.

```sh
runnel list -d app
runnel describe orders -d app
runnel find orders -d app --limit 5
runnel count accounts -d identity --filter '{"role":"admin"}'
runnel aggregate orders -d app --pipeline-file revenue.json
```

```json
{"ok":true,"data":{"env":"work","db":"identity","collection":"accounts","format":"ejson","count":5}}
```

MongoDB returns nothing, not an error, for a collection that doesn't exist.
Confirm the name with `list` before you report an empty `find` or a zero
`count` as a finding.

`--filter`, `--projection`, `--sort` and `--pipeline` take MongoDB's own
JSON syntax, with Extended JSON wrappers for typed values. Each has a `-file`
twin, and `-` as the file name reads stdin. Files avoid shell quoting
trouble, so prefer them for anything with `$`. A pipeline is an array of
stages. `find` and `export` also take `--skip`.

Results come back as canonical Extended JSON (EJSON) unless you pass
`--format json`. Values keep their BSON type in a wrapper:
`{"$numberInt":"3"}`, `{"$numberLong":"9007199254740993"}`,
`{"$numberDecimal":"15.50"}`, `{"$oid":"..."}`,
`{"$date":{"$numberLong":"1704067200000"}}`. Read the string inside the
wrapper as the value. Reuse the same wrappers in filters to match exact
values, for example `{"seq":{"$gte":{"$numberLong":"9007199254740993"}}}`.
`--format json` gives plainer numbers but fails with `ResultPrecisionLoss`
rather than round an Int64 that JavaScript can't hold exactly.

`find`, `aggregate` and `export` return 100 documents unless you pass
`--limit`, which goes up to 1000. The returned array also stops at 512 KiB.
Project fewer fields when you hit the byte cap. For more than 1000 documents,
page with a stable `--sort` and `--skip`, or compute the answer on the server
with `count` or an aggregation. A limit caps what comes back, not what a
writing pipeline does.

### Export

`export` takes the same flags as `find` plus `--output`, and writes the
documents to a new file as one array instead of printing them:

```sh
runnel export orders -d app --filter '{"status":"paid"}' --sort '{"_id":1}' --output paid-orders.ejson
```

```json
{"ok":true,"data":{"env":"work","db":"app","collection":"orders","format":"ejson","output":"/home/me/paid-orders.ejson","documents":100,"bytes":24048,"truncated":true,"truncationReason":"documents","limits":{"documents":100,"bytes":524288}}}
```

`--output` must name a file that doesn't exist yet, in a directory that
does. The extension doesn't pick the format; `--format` does. The same caps
apply, so check `truncated`. Above, the default limit of 100 cut the export
short; rerun with `--limit 1000` and a new file name. Past 1000 documents,
export in pages with `--skip`. An export is a bounded sample, not a backup.

## Scripts

Use `runnel run` when the built-in commands can't express the work: several
queries that depend on each other, data from two databases at once, sessions
and transactions, or driver methods with no CLI command.

A script is an ES module file (`.mjs` or `.js`) that default-exports an async function. Runnel calls it with one object:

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
{"ok":true,"data":{"env":"work","db":"app","format":"ejson","value":{"admins":{"$numberInt":"5"},"orders":{"$numberInt":"32"}},"limits":{"bytes":524288}}}
```

- `db` is the MongoDB Node driver's own `Db` for the database you selected
  with `-e`, `-c` and `-d`. Every documented driver method works. Runnel wraps
  it so that connection details such as options, topology and credentials read
  as `undefined`.
- `db.client` is the driver's `MongoClient`, under the same wrapper. Use
  `db.client.startSession()` for sessions and transactions, and
  `db.client.db(name)` for another database on the same connection.
  Transactions need a replica set or sharded cluster.
- `connect({ env, connection, db })` returns a `Db` for any registered target,
  chosen by name with the same rule as the CLI flags. Leave out a key only
  when that level has one choice. `connect` does not inherit the script's own
  flags.
- `args` is `{}` by default. `--args '<json>'` or `--args-file <file>` passes
  an object. Words after `--` arrive as an array of strings:
  `runnel run s.mjs -d app -- 42 eu` gives `["42","eu"]`.
- `bson` is the driver's BSON library: `new bson.ObjectId(id)`,
  `bson.Long.fromString(s)`, `bson.Decimal128.fromString(s)`. Arguments are
  plain JSON, so build typed values in the script. Pass large integers as
  strings.
- `signal` aborts when the run ends. Pass it to driver calls as `{ signal }`.

Return plain data: documents, arrays, numbers, strings. Runnel encodes it as
EJSON under `data.value`, up to 512 KiB. Don't return cursors or handles.
`undefined` at the top level becomes `null`; nested `undefined` fails with
`ResultEncodingFailed`. Runnel discards `console.log` output, so put anything
you need in the return value.

Every run has a deadline. `--timeout` takes one integer and one unit: `500ms`,
`30s`, `5m` or `1h`. Write `150s`, not `2m30s`. `0` turns the deadline off.
Without the flag the user's default applies, five minutes unless they changed
it. The clock starts when the command does. At the deadline Runnel aborts
`signal`, kills the script's database sessions and returns
`OperationTimedOut` or `ScriptTimedOut`.
Ctrl+C or a dropped CLI cancels the same way.

Runnel loads the script fresh on every run, resolves its path from your
current directory and resolves its imports from the script's own directory.
The script runs as the user's OS account with the database user's
permissions.

## Errors

Read `error.code`, fix that cause, then retry. The message usually names the
fix, and target errors list the valid names.

- `EnvironmentRequired`, `ConnectionRequired`, `DatabaseRequired`, or the
  `NotFound` variants: pick a name from the list in the message.
- `InputInvalid`, `InputTooLarge`: the message names the flag. JSON inputs are
  limited to 256 KiB each, and only one flag per command can read stdin.
- `QueryInvalid`: MongoDB rejected an operator or value.
- `ResultPrecisionLoss`: drop `--format json`.
- `ResultTooLarge`: return less, or project fewer fields.
- `OutputExists`: choose a new `--output` file name.
- `OperationTimedOut`, `ScriptTimedOut`: raise `--timeout`, or do less per run.
- `ScriptInvalid`: the module failed to load or has no default-exported
  function. `ScriptFailed` means the function threw; Runnel hides the thrown
  message, so return diagnostic values instead of throwing while you debug.
- `PermissionDenied`, `AuthenticationFailed`: the database user isn't allowed.
  Tell the user. Don't look for another way in.
- `SecretNotFound`, `SecretUnavailable`: the stored credential is missing or
  the OS keychain is locked. The user fixes this; see Management.

A timeout, cancellation, `WorkerCrashed`, `OperationOutcomeUnknown` or a lost
connection does not mean a write failed. It may have committed. Runnel never
replays a request. Before running anything that writes a second time, query
the data to see what happened. `runnel history` lists recent operations and
their outcomes, without arguments or results.

## Management

People set up connections; agents use them. When the user asks for help with
setup, run `runnel ui` and hand them the link it prints. It works once and
expires after 60 seconds, so run it again if they're too slow. In the browser
they add, test, rename and remove connections and replace credentials. A user
in a terminal can run `runnel add <environment>` instead, which asks for the
connection string at a hidden prompt.

Commands for you:

```sh
runnel connection test primary -e work       # ping, then refresh known databases
runnel connection databases primary -e work  # refresh known databases only
runnel history                               # recent operations, newest first
runnel config                                # catalog and settings, no credentials
runnel server status
runnel server stop                           # --force if it hangs
runnel skill status                          # add --json for machine output
runnel skill install                         # install this skill for the agents you pick
runnel update --check                        # report an available update; add --channel dev|stable to pick one
```

Database commands and `runnel ui` start the background server on demand. It
holds the connection pools and stops itself after 30 idle minutes. You never
need to start it. After an upgrade or a crash the next command starts a fresh
one. `runnel update` (only when the user asks) stops the server, installs the
exact new release, verifies the new binary and refreshes an installed skill.
Ask the user before running `runnel update` or `runnel skill remove`; both
change their setup, and removal also forgets which agents had the skill.

`RUNNEL_HOME`, set to an absolute path, points Runnel at a separate catalog.
Run `runnel server stop` before switching it.

Credential rotation (`runnel connection rotate`), `runnel settings set` and
removal of connections or environments change the user's setup. Do these only
when the user asks. See the [CLI reference](references/cli.md)
for limits, flags and output shapes.
