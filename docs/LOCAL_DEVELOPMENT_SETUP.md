# Running VEYRA Desk on this laptop

## Requirements

- Node.js 22.13 or later. This laptop has 24.19.0.
- Nothing else. There are no packages to install, no build step and no database server.

## Commands

Run them from the `VEYRA_DESK` folder.

| Command | What it does |
|---|---|
| `scripts/local.sh start` | Starts the server in the background and waits until it answers |
| `scripts/local.sh stop` | Stops it cleanly |
| `scripts/local.sh restart` | Stops and starts it. Needed after a change in `server/` or `config/` |
| `scripts/local.sh status` | Shows whether it is running |
| `scripts/local.sh backup` | Writes a checked copy of the database and attachments to `backups/` |

Then open http://127.0.0.1:3500. The sign-in page is the first page. The username and password are in `config/test-credentials.env`.

The server does not start by itself after the laptop restarts. Run the start command again.

## First-time setup on another Mac

1. Clone the repository, or copy the `VEYRA_DESK` folder.
2. Create `config/veyra.env` with `cp .env.example config/veyra.env`, as described in [ENVIRONMENT_CONFIGURATION.md](ENVIRONMENT_CONFIGURATION.md).
3. Restore the database as described in [DATABASE_SETUP_AND_MIGRATION.md](DATABASE_SETUP_AND_MIGRATION.md).
4. Run `scripts/local.sh start`.

## Problems

| Problem | What to do |
|---|---|
| The page does not open | Run `scripts/local.sh status`, then start it. Read `logs/server.err.log` if it fails |
| "Port 3500 is used by another program" | Change `PORT` and `PUBLIC_URL` in `config/veyra.env` |
| Signed out when using another VEYRA product | Use `127.0.0.1` for Desk and `localhost` for the other. Browsers share cookies between ports of the same address |
| "Too many failed sign-in attempts" | Wait 15 minutes or restart the server |
| Create issue is disabled | Add a product and a category under Administration, Configuration |

`npm start` also works, but it ignores `config/veyra.env` and uses port 3000, which VEYRA Sales uses here.
