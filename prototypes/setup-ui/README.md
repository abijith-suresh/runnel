# Setup UI prototype

A throwaway, clickable prototype of the Runnel setup UI for issue #56. It uses Solid 2 and
Vite with fake in-memory data. It never touches the server, the catalog or the OS keychain,
and it needs no database. Reload the page to reset everything.

This folder sits outside the npm workspaces and is never merged.

## Run it

```sh
cd prototypes/setup-ui
npm start
```

`npm start` installs the dependencies, starts Vite and opens the page in your browser
(usually http://localhost:5199).

## What to click

- **Connections**: environments with their connections, default connection and known
  databases. Rename or remove an environment from its header.
- **Add connection**: pick an environment, pick MongoDB, paste a string, check the name.
  Saving opens the connection and runs a test.
- **A connection** (for example `work / atlas-main`): test it, choose the default database,
  replace the credential, rename or remove it. `personal / cluster0` shows a failed test.
- **Status**: server facts, memory over 30 minutes, recent operations and settings.

The dashed **Prototype** pill in the bottom-right corner switches the remove confirmation
between two variants (one click, or type the name). It can also make the next test time
out, or reset the fake data. The pill is not part of the design.
