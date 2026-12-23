---
"@abijith-suresh/runnel": patch
---

`runnel server stop` now waits for pending history writes to be saved before confirming the stop. If saving takes longer than the 10-second shutdown limit, the write is still lost and `server stop` reports `OutcomeUnknown` instead of confirming the stop.
