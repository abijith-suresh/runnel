---
"@abijith-suresh/runnel": major
---

Command names, settings and output changed. The old names have no aliases. Your connections and their saved connection strings keep working, and so do your settings. Update scripts and prompts that use an old name, and run `npx skills add abijith-suresh/runnel` again if you installed the agent skill.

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
