---
"@abijith-suresh/runnel": minor
---

Commands are faster and need less setup.

- Commands start more than four times faster, can run at the same time instead of queueing, and an install takes about 5 MB.
- Database lists load and update themselves. A new database works as soon as you name it with `-d`.
- `runnel ui` opens Runnel in your browser, on WSL too. On its own it never prints the private link, so an agent can run it. If no browser opens, `runnel ui --print` shows you the link in a terminal.
- New commands rename connections and environments: `runnel connection rename` and `runnel environment rename`.
- Every setting applies at once, including both idle timeouts.
- Each script gets its own process. When a run is cancelled or out of time, Runnel ends the process and its database sessions, even if the script is blocked.
- The agent skill takes a new agent from no connections to a first query, and tells it what to do about each error. `runnel guide` prints it offline.
