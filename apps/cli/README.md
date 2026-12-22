# Runnel

Let your coding agent query MongoDB by name. You add the connection on your
computer, and the connection string stays out of the chat.

> In the reporting database, count yesterday's orders by status using UTC.
> Return only the counts.

Runnel runs on your computer and keeps credentials in your operating system's
credential storage. **Your database user's permissions decide what the agent can
read or change.** For reporting, use a read-only user. Your agent sees the query
results.

## Connect your first database

Install Node.js 24.19.0 or later, then install the dev build and open Runnel:

```sh
npm install -g @abijith-suresh/runnel@dev
runnel ui
```

Runnel opens in your browser. Choose **Add connection**, name an environment such
as `work`, paste the connection string and name the connection. Runnel connects
to check it, then shows the databases it found.

If no browser opens, run `runnel ui --print` and open the private link yourself. It
works once.

## Give your agent a task

> Run `runnel guide` and `runnel connection list`. Find the reporting database.
> If several connections match, ask me which one to use.

Then ask your question. To teach your agents Runnel for good, add its skill once:

```sh
npx skills add abijith-suresh/runnel
```

To update Runnel, run the `npm install` command again.

[Agent skill](https://github.com/abijith-suresh/runnel/blob/main/apps/cli/skills/runnel/SKILL.md) · [CLI reference](https://github.com/abijith-suresh/runnel/blob/main/apps/cli/skills/runnel/references/cli.md) · [Contributing](https://github.com/abijith-suresh/runnel/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/abijith-suresh/runnel/blob/main/LICENSE)
