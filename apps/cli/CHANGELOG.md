# @abijith-suresh/runnel

## 1.0.0

### Major Changes

- 924ab96: First stable release.

### Minor Changes

- 4376351: Browse collections read-only in the local UI: pick a connection and database, run a find or count, page through results and copy any document. Long document lines wrap on narrow screens.
- 1a6d7da: Add `runnel skill install`, `runnel skill remove` and `runnel skill status` to install the bundled agent skill for the agents you pick through the pinned Vercel Skills CLI, remember the choice, and offer it once on first interactive run. Add `runnel update [--channel dev|stable] [--check] [--json]` to update a global npm install: it stops the background server, installs the exact release, verifies the new binary and refreshes an installed skill.

### Patch Changes

- 27b1b56: The bundled agent skill and its offline command reference now take a new agent from an empty inventory to a first query: they say when to ask a person to run `runnel ui`, how to resolve ambiguous targets and how to pick a database.
- a4292fe: On Windows, catalog and history updates retry briefly when another process is reading the file instead of failing. `runnel ui` and `runnel history` report a clear error when a configuration path such as `RUNNEL_HOME` is not absolute.
- 6c5b6bb: The local UI responds to every action. Buttons that are working say so ("Testing…", "Saving…", "Removing…"), slow loads show placeholders, Settings confirms each saved value and a theme applies as soon as you pick it. A failed removal shows its error in the dialog. Pages, menus, dialogs and toasts move with light spring motion; with reduced motion turned on in the OS, they fade in without moving.
- c4a3593: `runnel server stop` and `runnel server reset` finish within a bounded time even when a database client never closes. If an old client is still open, `reset` reports `DatabaseTimedOut` instead of success; run `runnel server stop` to end it.
- a3763ab: Browse colours documents: keys, strings, numbers and literals, and EJSON type keys such as `$oid` each take their own readable colour in both themes. Values still render as plain text, and Copy document copies exactly what is shown. The sidebar collapses to an icon rail from its button, by mouse or keyboard, for more room on laptop screens, and expands again from the same button. Page titles line up across screens, and the collection list's divider runs the full height of the results.
