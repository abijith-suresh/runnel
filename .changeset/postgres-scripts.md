---
"@abijith-suresh/runnel": minor
---

`runnel run` works with Postgres, and one script can use databases of different types, for example to copy from MongoDB to Postgres.

- A script on a Postgres connection gets `db.query(sql, values)` and `db.connect()`, as in the `pg` driver. A client from `db.connect()` can hold a transaction.
- `connect({ env, connection, db })` returns the right kind of handle for any connection. None of them leads to a connection string.
- A script can catch a rejected statement and read Postgres' own message, code and constraint. `runnel guide scripts` has an example.
- When a run is cancelled, crashes or is out of time, Runnel ends its running statement and open transaction in the database too.
