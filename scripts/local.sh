#!/bin/bash
# Runs VEYRA Desk on this Mac: scripts/local.sh start|stop|restart|status|backup
# Settings come from config/veyra.env. Only a process that is this project's own server is ever stopped.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
ENV_FILE="$ROOT/config/veyra.env"
PID_FILE="$ROOT/run/veyra.pid"
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE. See docs/ENVIRONMENT_CONFIGURATION.md."; exit 1; }
# Read KEY=value lines literally, so values with spaces work and nothing is executed.
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in ''|'#'*) continue ;; *=*) export "${line%%=*}=${line#*=}" ;; esac
done < "$ENV_FILE"
URL="http://${HOST:-127.0.0.1}:${PORT:-3000}"

healthy() { curl -fsS --max-time 3 "$URL/api/health" 2>/dev/null | grep -q '"ok":true'; }
# The recorded pid counts only if it runs server/index.js from this folder.
our_pid() {
  [ -f "$PID_FILE" ] || return 1
  local pid; pid="$(cat "$PID_FILE")"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  ps -p "$pid" -o command= 2>/dev/null | grep -q 'server/index\.js' || return 1
  [ "$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" = "$ROOT" ] || return 1
  echo "$pid"
}
start() {
  if pid="$(our_pid)"; then echo "Already running (pid $pid) at $URL"; return; fi
  if lsof -nP -iTCP:"${PORT:-3000}" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port ${PORT:-3000} is used by another program. Change PORT and PUBLIC_URL in config/veyra.env."; exit 1
  fi
  mkdir -p "$ROOT/logs" "$ROOT/run"
  nohup node server/index.js >> "$ROOT/logs/server.log" 2>> "$ROOT/logs/server.err.log" < /dev/null &
  echo $! > "$PID_FILE"
  for _ in $(seq 1 40); do healthy && { echo "VEYRA Desk is running at $URL"; return; }; sleep 0.5; done
  echo "The server did not answer. See logs/server.err.log."; exit 1
}
stop() {
  if ! pid="$(our_pid)"; then echo "Not running."; rm -f "$PID_FILE"; return; fi
  kill -TERM "$pid"
  for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || { rm -f "$PID_FILE"; echo "Stopped."; return; }; sleep 0.5; done
  echo "Still closing after 15 seconds (an open browser tab can hold a connection). Close the tab and try again."; exit 1
}
case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if pid="$(our_pid)" && healthy; then echo "Running (pid $pid) at $URL"; else echo "Not running."; fi ;;
  backup) node scripts/backup.js "$ROOT/backups/$(date +%Y%m%d-%H%M%S)" ;;
  *) echo "Usage: scripts/local.sh start|stop|restart|status|backup"; exit 2 ;;
esac
