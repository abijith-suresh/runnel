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

## Screens

- **Connections**: environments and their connections. Rename or remove an environment
  from its header.
- **Add connection**: pick an environment or create one inline, paste the string, name it.
  Saving opens the connection and tests it.
- **A connection**: test, default database, replace credential, make default, rename,
  remove. `personal / cluster0` shows a failed test.
- **Activity**: recent operations.
- **Settings**: idle timeouts, history size, theme, stop the server.
