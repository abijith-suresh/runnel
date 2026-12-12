# @abijith-suresh/runnel

## 1.0.0

### Major Changes

- 924ab96: First stable release.

### Minor Changes

- 4376351: Browse collections read-only in the local UI: pick a connection and database, run a find or count, and page through results.

### Patch Changes

- 27b1b56: Rewrite the bundled skill and guide so a fresh agent can work from them alone.
- a4292fe: Retry transient Windows reader lock errors during catalog and history updates, and consistently report non-absolute `RUNNEL_HOME` errors in `ui` and `history`.
- ba5ac5b: Update effect to 4.2.0 and the MongoDB driver to 7.10.0.
- 6c5b6bb: The local UI answers every action. The sidebar highlight slides to the page you open, and lists, results and empty states flow in instead of popping up. Slow loads show placeholders, and buttons doing work say so ("Testing…", "Saving…", "Removing…"). Settings confirms each saved value, and a theme applies as soon as you pick it. Switching Browse to Count runs it right away, and each document has a copy button. A failed removal now stays in its dialog. Following a sidebar link from the keyboard keeps focus on that link. With reduced motion turned on, things fade in without moving.
- 2be4483: Wrap long Browse document lines on narrow screens so the full result stays readable.
- c4a3593: Remove the retired separate database worker from the package, and stop or reset the server within a bounded time even when a database client never finishes closing. `runnel server reset` now fails with `DatabaseTimedOut` instead of reporting success when an old client did not close; `runnel server stop` ends it. In the setup UI, an environment named `__new` is now selectable instead of being treated as a new environment.
- 38e6515: The local UI's buttons give under a press and spring back, menus and selects grow from the control that opened them, and dialogs and toasts arrive with a light spring. With reduced motion turned on in the OS, they fade in without moving. Browse no longer reloads the database list over and over after you pick a connection, and an open Database list stays open while the list refreshes.
