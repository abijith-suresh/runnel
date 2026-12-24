---
"@abijith-suresh/runnel": patch
---

Database names that MongoDB allows but Runnel refused now work with `-d` and show up in `runnel databases`, such as names with `:`, `*`, `|` or `?`. A name that can't exist, such as `a.b`, now fails with `DatabaseNotFound` and the names to choose from, instead of `InputInvalid`.
