---
"@abijith-suresh/runnel": patch
---

Database commands can run concurrently and share one MongoDB client per stored credential. Each `run` gets a fresh process. Cancelling a script also stops its database sessions, even if the script blocks the event loop.
