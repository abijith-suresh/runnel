---
"@abijith-suresh/runnel": patch
---

Remove the retired separate database worker from the package, and stop or reset the server within a bounded time even when a database client never finishes closing. In the setup UI, an environment named `__new` is now selectable instead of being treated as a new environment.
