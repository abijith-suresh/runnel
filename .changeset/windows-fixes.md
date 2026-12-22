---
"@abijith-suresh/runnel": patch
---

On Windows, a command run from PowerShell no longer hangs when it starts Runnel and its output is piped. Saving connections and history tries again when another process is reading the file. On every system, a relative `RUNNEL_HOME` gives a clear error.
