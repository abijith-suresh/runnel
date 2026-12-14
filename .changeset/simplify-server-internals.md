---
"@abijith-suresh/runnel": patch
---

`runnel server stop` and `runnel server reset` finish within a bounded time even when a database client never closes. If an old client is still open, `reset` reports `DatabaseTimedOut` instead of success; run `runnel server stop` to end it.
