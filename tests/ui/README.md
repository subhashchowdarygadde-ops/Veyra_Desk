# Browser checks

These scripts drive headless Microsoft Edge over the DevTools protocol and check the real pages.
They are not part of `npm test` because they need Edge and a running server.

## Run

1. Seed a throwaway database and start the server on port 3111:

   ```
   set VEYRA_TEST_PASSWORD=<a password of your choice, 12 characters or more>
   set DATA_DIR=%TEMP%\tracker-ui-data
   node server/seed.js --force
   set PORT=3111
   node server/index.js
   ```

2. In another window, from the project folder, set the same `VEYRA_TEST_PASSWORD`, then run:

   ```
   node tests/ui/pages.check.js
   node tests/ui/resolved-ticket.check.js
   node tests/ui/roles.check.js
   node tests/ui/configuration.check.js
   node tests/ui/invitations.check.js
   node tests/ui/bulk-import.check.js
   node tests/ui/org-import.check.js
   node tests/ui/users-directory.check.js
   ```

   `tests/ui/lib/browser.js` is the shared Edge helper used by `roles.check.js`.

Each script prints a JSON report and exits non-zero on failure. Screenshots are written to
the system temp folder (`issue-tracker-ui-shots3`, `issue-tracker-ui-shots4`).

Optional environment variables: `BASE_URL` (default `http://127.0.0.1:3111`) and `EDGE_PATH`
(default Edge install path).

## Demo accounts

`client.nb1`, `support1` and `admin`, with the password you set in `VEYRA_TEST_PASSWORD`.

`tests/ui/organisations.check.js` checks the organisation switcher: one sidebar entry, search, keyboard selection, keeping the current section when switching organisation, and the workspace tabs. Run it the same way.
