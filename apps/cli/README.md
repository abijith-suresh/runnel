# Runnel

Let your coding agent query MongoDB by name. You set up the connection on
your computer and keep the connection string out of chat.

> In the reporting database, count yesterday’s orders by status using UTC.
> Return only the counts.

Runnel keeps credentials in your operating system’s credential store. A local
server manages database connections and the setup page. **Your database user’s
permissions determine what the agent can read or change.** For reporting, use
a read-only account. Your coding agent can see the query results.

## Connect your first database

Install Node.js 24.19.0 or later, then run the dev build.

```sh
npm install -g @abijith-suresh/runnel@dev
runnel ui
```

On first run, it offers to install the agent skill (or run `runnel skill install`). Update with `runnel update`.

Open the one-time link yourself. Choose an environment, name the connection
and enter the connection string on the local page. Check that the database you
want appears. Keep the setup link private.

## Give your agent a task

> Run `runnel guide` and `runnel ls`. Find the reporting database. If several
> connections match, ask me which one to use.

Then ask your question. Run `runnel skill install` first and pick your coding
agents there; `runnel skill status` reports the installed skill. The bundled
copy still prints offline at the path from `runnel skill path`, even before
setup.

[Agent skill](https://github.com/abijith-suresh/runnel/blob/main/apps/cli/skills/runnel/SKILL.md) · [CLI reference](https://github.com/abijith-suresh/runnel/blob/main/apps/cli/skills/runnel/references/cli.md) · [Contributing](https://github.com/abijith-suresh/runnel/blob/main/CONTRIBUTING.md)
