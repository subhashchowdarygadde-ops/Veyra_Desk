#!/usr/bin/env bash
# Writes a consistent backup of the live database and uploads to a new timestamped folder.
# Schedule it with the timer in the docs (DATABASE_BACKUP_AND_RESTORE.md). Run as the veyra user.
#   KEEP_DAYS (optional): delete backup folders older than this many days. Unset = keep everything.
set -euo pipefail
DATA_DIR="${DATA_DIR:-/var/lib/veyra/data}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/veyra}"
APP_DIR="${APP_DIR:-/opt/veyra/app}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
DATA_DIR="$DATA_DIR" node "$APP_DIR/scripts/backup.js" "$BACKUP_DIR/$STAMP"
if [[ -n "${KEEP_DAYS:-}" ]]; then
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '[0-9]*-[0-9]*' -mtime "+$KEEP_DAYS" -exec rm -rf {} +
fi
