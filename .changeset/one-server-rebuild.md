---
"@abijith-suresh/runnel": major
---

Runnel is faster and much smaller. Commands start about five times faster, and an install takes about 5 MB instead of 101 MB. One background server now does all the work, and the terminal and the browser are thin clients of it. Commands can run at the same time instead of queueing. Each `run` gets its own process, which is stopped with its database sessions on cancellation, even if the script is blocked.

Existing catalogs and credentials keep working. If you used an earlier dev build, run `runnel server stop` before you install this one. These things changed:

- Removed `runnel skill`, `runnel update`, `runnel config`, `runnel connection databases`, `runnel server reset` and `runnel server stop --force`. Add the agent skill with `npx skills add abijith-suresh/runnel`, update with `npm install -g`, and use `runnel settings` and `runnel connection test`.
- `truncated` is now `false`, `"documents"` or `"bytes"` and replaces `truncationReason`. Results name the `connection` they used and no longer repeat their `limits`.
- `runnel settings` prints the settings alone, and `settings set` also accepts `--history-limit` and `--theme`.
- `runnel ls --refresh` succeeds when some connections can't be reached and reports each one under `refreshError`.
- `runnel ui` prints only the link.
- Several error codes have new names, such as `CredentialNotFound`, `ResultInexact` and `OutcomeUnknown`. `runnel guide errors` lists them all.
- Scripts run in their own directory, so relative file paths resolve next to the script. Before, they ran wherever the server had first started.
- Commands run from PowerShell no longer hang when they start the server and their output is piped.
- `runnel server stop` no longer waits up to ten seconds for a stalled browser connection.
- History moved to `history.jsonl` and starts empty.
