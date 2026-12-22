# Testing guide

## Automated suite

```bash
npm test
```

It uses temporary databases and never touches `data/`. Result on 22 December 2026: 536 tests, 517 passed, 0 failed, 19 skipped.
The old laptop had 529 tests and 510 passed, before the import-column tests were added. The skipped tests cover routes for which the workspace-isolation sweep has no sample records.

## Workflow check

`tests/e2e/workflows.check.js` signs in as seven users and creates, edits and removes records over HTTP. Run it only on a copy:

```bash
T="$(mktemp -d)"; node scripts/restore.js "$(ls -t backups/*/tracker-*.db | head -1)" "$T/tracker.db"
DATA_DIR="$T" PORT=3511 node server/index.js
```

In a second terminal, set `VEYRA_TEST_PASSWORD` to the value in `config/test-credentials.env`, then:

```bash
E2E_DISPOSABLE=yes BASE_URL=http://127.0.0.1:3511 node tests/e2e/workflows.check.js
```

Result on 22 December 2026: 146 checks, 144 passed. The other two are BUG-1 and BUG-2 in [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md).

## Browser checks

The eleven scripts in `tests/ui/` were written for Edge on Windows. Chrome works on a Mac. They need a server on port 3111 with a
disposable demo database (see [DEPLOYMENT.md](DEPLOYMENT.md), section 3a):

```bash
export EDGE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" TEMP="$(mktemp -d)"
for f in tests/ui/*.check.js; do node "$f"; done
```

Result on 22 December 2026: 10 scripts, 116 checks, all passed. `org-import.check.js` was added later that day
and run on its own on a copy of the restored data: 26 checks, all passed. Some scripts leave a headless Chrome running, which can be closed.

## Trying it by hand

| Sign in as | Try |
|---|---|
| `admin` | Administration: add a product and category, a user and an organisation. Then raise an issue |
| `support1` | Open a ticket, reply to the client, add an internal note, attach a file, resolve it |
| `client.nb1` | See the same ticket without the internal note, confirm the resolution, send an appreciation |
| `client.mp1` | Confirm that Northbridge tickets are not visible |
| `lead` | Recognition dashboard, submitted milestones, templates, audit log |

All demo accounts use the password in `config/test-credentials.env`.

## Not tested

- Real email delivery, which needs Resend credentials.
- Safari and Firefox. Only Chrome was used.
- The Linux deployment, and load with many users.
- An organisation import of close to 1,000 rows through the screen.
