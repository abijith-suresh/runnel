---
"@abijith-suresh/runnel": patch
---

On Windows, catalog and history updates retry briefly when another process is reading the file instead of failing. `runnel ui` and `runnel history` report a clear error when a configuration path such as `RUNNEL_HOME` is not absolute.
