---
"@abijith-suresh/runnel": patch
---

Remove the retired separate database worker from the package, and stop or reset the server within a bounded time even when a database client never finishes closing. `runnel server reset` now fails with `DatabaseTimedOut` instead of reporting success when an old client did not close; `runnel server stop` ends it. In the setup UI, an environment named `__new` is now selectable instead of being treated as a new environment.
