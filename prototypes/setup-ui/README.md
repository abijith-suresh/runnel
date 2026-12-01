# Setup UI prototype

A throwaway, clickable prototype of the Runnel setup UI for issue #56, round 4. It is built
on the UI kit from #64, with fake in-memory data. It never touches the server, the catalog
or the OS keychain, and it needs no database. Reload the page to reset everything.

This folder sits outside the npm workspaces and is never merged. `src/kit/` is a copy of
`packages/ui/src` from the `feat/ui-kit` branch.

## Run it

```sh
cd prototypes/setup-ui
npm start
```

`npm start` installs the dependencies, starts Vite and opens the page in your browser
(usually http://localhost:5199).

The theme follows the OS; Settings can pin Dark or Light. Navigation is a sidebar that
collapses to a top bar with a menu button on narrow screens.

## Screens

- **Connections**: one table grouped by environment, with name, provider and host,
  status, and a menu per row. Rename or remove an environment from its row's menu.
- **Add connection**: pick an environment or create one inline, paste the string, name it.
  Saving opens the connection and tests it.
- **A connection**: status with Test, known databases, Replace credential, Rename, Remove.
  `personal / cluster0` shows a failed test.
- **Activity**: recent operations.
- **Settings**: idle timeouts, history size, theme, stop the server.
