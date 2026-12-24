---
"@abijith-suresh/runnel": minor
---

Runnel now works with Postgres. Add a `postgres://` or `postgresql://` connection string as you would a MongoDB one, in the UI or with `runnel connection add`.

- `runnel tables` lists the tables and views, and `runnel describe <table>` shows columns, keys, checks and indexes. Both write names the way SQL needs them.
- `runnel query <sql>` runs one statement, with `--params` for values. Large and decimal numbers, dates and `jsonb` arrive exact. `--output` saves the rows to a file.
- When Postgres rejects a statement, you get its own message and the position, but never a part of the connection string.
- The database user's permissions decide what a query may change. Ctrl+C and the 15 second limit end the statement in the database too.
- `sslmode`, `channel_binding` and certificate files work as they do in `psql`. PgBouncer and CockroachDB work too.

`runnel run` and the Browse screen are still for MongoDB only.
