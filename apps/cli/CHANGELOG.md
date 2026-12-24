# @abijith-suresh/runnel

## 1.0.0

### Major Changes

- 7555cf9: Command names, settings and output changed. The old names have no aliases. Your connections and their saved connection strings keep working, and so do your settings. Update scripts and prompts that use an old name, and run `npx skills add abijith-suresh/runnel` again if you installed the agent skill.
  
  Changes since `1.0.0-dev.20261222.29`:
  
  | Old | New |
  | --- | --- |
  | `runnel ls` | `runnel connection list` |
  | `runnel ls --refresh`, `runnel connection test <name> -e <env>` | `runnel databases -e <env> -c <name>`, for one connection. You rarely need it, because database lists now update themselves. |
  | `runnel list` | `runnel collections` |
  | `runnel add <env> -c <name>` | `runnel connection add <name> -e <env>`. The name is required. It connects first and saves nothing if that fails. Add `--offline` to save without connecting. |
  | `runnel connection rotate` | `runnel connection replace` |
  | `runnel settings`, `runnel settings get` | `runnel config list`, or `runnel config get <key>` for one |
  | `runnel settings set --<setting> <value>` | `runnel config set <key> <value>`, one setting at a time |
  | `--script-timeout-ms 60000` | `script-timeout 1m` |
  | `--idle-timeout-ms 600000` | `idle-timeout 10m` |
  | `--pool-idle-timeout-ms 60000` | `pool-idle-timeout 1m` |
  | `--history-enabled false` | `history false` |
  | `--history-limit 500` | `history-limit 500` |
  | `--theme dark` | `theme dark` |
  | `runnel ui --open` | `runnel ui` |
  | `runnel ui`, to print the link | `runnel ui --print`, only in a terminal. It prints a sentence before the link. |
  | Stop server, memory use and the database client setting in the UI | `runnel server stop`, `runnel server status` and the `pool-idle-timeout` setting |
  
  - `knownDatabases` is now `databases`, and is `null` until Runnel has loaded the list. `refreshedAt` and `refreshError` are gone.
  - The `runnel config` commands print the keys above instead of names such as `scriptTimeoutMs`, and times such as `"5m"` instead of milliseconds. `config set` prints only the setting it changed. A value out of range is now a usage error on stderr.
  - `runnel databases` returns the `env` and `connection` it used, and is recorded in history.
  - History calls `list` `collections`, and leaves out the `list` entries it already had.
  - Error codes keep their names, but many messages are reworded.
  
  If your dev build is older than `1.0.0-dev.20261220.28`, run `runnel server stop` before you install this one. These changes apply to you too:
  
  | Old | New |
  | --- | --- |
  | `runnel skill install` and the other `skill` commands | `npx skills add abijith-suresh/runnel` |
  | `runnel guide skill` | `runnel guide all` |
  | `runnel update`, with or without options | `npm install -g @abijith-suresh/runnel` |
  | `runnel config`, to show everything | `runnel connection list` and `runnel config list` |
  | `runnel connection databases <name> -e <env>` | `runnel databases -e <env> -c <name>` |
  | `runnel server reset`, `runnel server stop --force` | `runnel server stop` |
  | `runnel count --format` | `runnel count`, which returns a plain number, or fails with `ResultInexact` if it is too large for one |
  | `truncated: true` with `truncationReason` and `limits` | `truncated: "documents"` or `truncated: "bytes"` |
  
  - Query results name the `connection` they used.
  - `runnel server status` reports `active` instead of `protocol` and `worker`.
  - Many error codes have new names, such as `CredentialNotFound`, `ResultInexact` and `OutcomeUnknown`. `runnel guide errors` lists them all.
  - A command takes at most 1 MiB of input in total, instead of 256 KiB for each input.
  - Scripts run in the directory you call `runnel run` from, as with `node script.mjs`.
  - A result no longer carries a warning when history can't be written.
  - History starts empty, and its entries have a new shape. An export is recorded as `find`.
- 924ab96: First stable release.

### Minor Changes

- 7555cf9: Commands are faster and need less setup.
  
  - Commands start more than four times faster, can run at the same time instead of queueing, and an install takes about 5 MB.
  - Database lists load and update themselves. A new database works as soon as you name it with `-d`.
  - `runnel ui` opens Runnel in your browser, on WSL too. On its own it never prints the private link, so an agent can run it. If no browser opens, `runnel ui --print` shows you the link in a terminal.
  - New commands rename connections and environments: `runnel connection rename` and `runnel environment rename`.
  - Every setting applies at once, including both idle timeouts.
  - Each script gets its own process. When a run is cancelled or out of time, Runnel ends the process and its database sessions, even if the script is blocked.
  - The agent skill takes a new agent from no connections to a first query, and tells it what to do about each error. `runnel guide` prints it offline.
- 7555cf9: The local UI is simpler and does more by itself.
  
  - Connections is one page. It checks each connection in the background and shows its databases, or what went wrong. You can add, rename and remove connections and environments, and replace connection strings.
  - Browse finds and counts documents in any collection without changing them. It pages through results, colors values by type and copies a document exactly as shown. The address keeps your place across reloads and tabs.
  - History shows recent commands from the terminal and updates itself.
  - Settings saves each change as you make it. The theme now applies before the page first shows.
  - A private link works for 5 minutes. A browser then stays connected in every tab until Runnel stops, instead of for 15 minutes in one tab.
  - The sidebar shows the running version, and collapses for more room.
- 5e482b6: Runnel now works with Postgres. Add a `postgres://` or `postgresql://` connection string as you would a MongoDB one, in the UI or with `runnel connection add`.
  
  - `runnel tables` lists the tables and views, and `runnel describe <table>` shows columns, keys, checks and indexes. Both write names the way SQL needs them.
  - `runnel query <sql>` runs one statement, with `--params` for values. Large and decimal numbers, dates and `jsonb` arrive exact. `--output` saves the rows to a file.
  - When Postgres rejects a statement, you get its own message and the position, but never a part of the connection string.
  - The database user's permissions decide what a query may change. Ctrl+C and the 15 second limit end the statement in the database too.
  - `sslmode`, `channel_binding` and certificate files work as they do in `psql`. PgBouncer and CockroachDB work too.
  
  `runnel run` and the Browse screen are still for MongoDB only.

### Patch Changes

- e4bbfb8: Database names that MongoDB allows but Runnel refused now work with `-d` and show up in `runnel databases`, such as names with `:`, `*`, `|` or `?`. A name that can't exist, such as `a.b`, now fails with `DatabaseNotFound` and the names to choose from, instead of `InputInvalid`.
- 42d9c8c: `runnel server stop` now waits for pending history writes to be saved before confirming the stop. If saving takes longer than the 10-second shutdown limit, the write is still lost and `server stop` reports `OutcomeUnknown` instead of confirming the stop.
- 7555cf9: On Windows, a command run from PowerShell no longer hangs when it starts Runnel and its output is piped. Saving connections and history tries again when another process is reading the file. On every system, a relative `RUNNEL_HOME` gives a clear error.
