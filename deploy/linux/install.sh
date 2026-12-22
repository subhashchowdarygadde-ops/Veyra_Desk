#!/usr/bin/env bash
# Installs or upgrades Veyra on a Linux host (systemd). Run as root from the deploy/linux folder of the source.
#
#   sudo ./install.sh [--app-dir /opt/veyra/app] [--data-dir /var/lib/veyra/data] [--backup-dir /var/backups/veyra]
#
# - Data lives outside the application folder. Fresh install: an empty database, no demo or pilot data.
# - Upgrade (the database exists): a consistent backup is taken first, then the application files are replaced
#   and the additive schema migration runs. The database file is never replaced or reset.
# - Secrets go in /etc/veyra/veyra.env (mode 0640), created from the example on first install. Never in the source.
set -euo pipefail

APP_DIR=/opt/veyra/app
DATA_DIR=/var/lib/veyra/data
BACKUP_DIR=/var/backups/veyra
while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-dir) APP_DIR="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
SRC="$(cd "$(dirname "$0")/../.." && pwd)"
[[ -f "$SRC/server/index.js" ]] || { echo "Run this script from deploy/linux inside the Veyra source." >&2; exit 1; }

command -v node >/dev/null || { echo "Node.js is not installed. Install Node.js 22.13 or later first." >&2; exit 1; }
NODE_VERSION="$(node -p 'process.versions.node')"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || { echo "Node.js $NODE_VERSION is too old. Veyra needs 22.13.0 or later." >&2; exit 1; }

case "$DATA_DIR/" in "$SRC/"*|"$APP_DIR/"*) echo "The data folder must be outside the source and application folders." >&2; exit 1 ;; esac

id veyra >/dev/null 2>&1 || useradd --system --home-dir /var/lib/veyra --shell /usr/sbin/nologin veyra
install -d -o veyra -g veyra -m 0750 "$DATA_DIR" "$BACKUP_DIR" "$APP_DIR" "$(dirname "$DATA_DIR")"
install -d -m 0755 /etc/veyra

ENV_FILE=/etc/veyra/veyra.env
if [[ ! -f "$ENV_FILE" ]]; then
  sed "s#^DATA_DIR=.*#DATA_DIR=$DATA_DIR#" "$SRC/deploy/linux/veyra.env.example" > "$ENV_FILE"
  chmod 0640 "$ENV_FILE"; chown root:veyra "$ENV_FILE"
  echo "Created $ENV_FILE. Review PORT, HOST, PUBLIC_URL and SECURE_COOKIES before starting."
else
  echo "Kept existing $ENV_FILE."
fi

if [[ -f "$DATA_DIR/tracker.db" ]]; then
  STAMP="$(date +%Y%m%d-%H%M%S)"
  echo "Existing database found. Backing up first to $BACKUP_DIR/$STAMP"
  runuser -u veyra -- env DATA_DIR="$DATA_DIR" node "$SRC/scripts/backup.js" "$BACKUP_DIR/$STAMP"
fi

# Application files: everything except data, history, tests and local archives.
tar -C "$SRC" \
  --exclude='./data' --exclude='./.git' --exclude='./tests' --exclude='./deploy' --exclude='./node_modules' \
  --exclude='*.zip' --exclude='.env*' --exclude='*.log' --exclude='*.db' --exclude='*.db-wal' --exclude='*.db-shm' \
  -cf - . | tar -C "$APP_DIR" -xf -
chown -R root:root "$APP_DIR"; find "$APP_DIR" -type d -exec chmod 0755 {} +; find "$APP_DIR" -type f -exec chmod 0644 {} +

# Schema migration (additive; seeds nothing).
(cd "$APP_DIR" && runuser -u veyra -- env DATA_DIR="$DATA_DIR" node scripts/migrate.js)

install -m 0644 "$SRC/deploy/linux/veyra.service" /etc/systemd/system/veyra.service
systemctl daemon-reload
systemctl enable veyra >/dev/null
echo ""
echo "Installed. Start with: sudo systemctl start veyra   Status: systemctl status veyra"
echo "First administrator: sudo -u veyra env DATA_DIR=$DATA_DIR node $APP_DIR/scripts/create-admin.js"
