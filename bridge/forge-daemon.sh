#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$HERE/.forge-bridge.env"
RUNTIME_DIR="$HERE/.runtime"
PID_FILE="$RUNTIME_DIR/bridge.pid"
LOG_FILE="$RUNTIME_DIR/bridge.log"
mkdir -p "$RUNTIME_DIR"

if [ ! -f "$ENV_FILE" ]; then
  echo "Forge Bridge is not configured. Run: bash $HERE/setup-termux.sh" >&2
  exit 2
fi
# shellcheck disable=SC1090
source "$ENV_FILE"

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "Node.js is required. Install it with: pkg install nodejs" >&2
  exit 2
fi

is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

health_ok() {
  local url="http://${FORGE_BRIDGE_HOST:-127.0.0.1}:${FORGE_BRIDGE_PORT:-38791}/bridge/health"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 -H "Authorization: Bearer $FORGE_BRIDGE_TOKEN" "$url" >/dev/null 2>&1
    return $?
  fi
  "$NODE_BIN" -e 'const [u,t]=process.argv.slice(1);fetch(u,{headers:{Authorization:`Bearer ${t}`}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' "$url" "$FORGE_BRIDGE_TOKEN" >/dev/null 2>&1
}

start_bridge() {
  if is_running; then
    echo "Forge Bridge already running (PID $(cat "$PID_FILE"))."
    return 0
  fi
  if health_ok; then
    echo "Forge Bridge is already reachable on http://${FORGE_BRIDGE_HOST:-127.0.0.1}:${FORGE_BRIDGE_PORT:-38791}."
    return 0
  fi
  rm -f "$PID_FILE"
  if command -v termux-wake-lock >/dev/null 2>&1; then
    termux-wake-lock >/dev/null 2>&1 || true
  fi
  nohup "$NODE_BIN" "$HERE/server.mjs" >>"$LOG_FILE" 2>&1 </dev/null &
  local pid=$!
  echo "$pid" > "$PID_FILE"
  local i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    if health_ok; then
      echo "Forge Bridge started in background (PID $pid)."
      echo "Studio: http://${FORGE_BRIDGE_HOST:-127.0.0.1}:${FORGE_BRIDGE_PORT:-38791}"
      echo "Log: $LOG_FILE"
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.25
  done
  echo "Forge Bridge failed to become healthy. Recent log:" >&2
  tail -n 30 "$LOG_FILE" 2>/dev/null || true
  kill "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
  exit 1
}

stop_bridge() {
  if is_running; then
    local pid
    pid="$(cat "$PID_FILE")"
    kill "$pid" 2>/dev/null || true
    local i
    for i in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
    done
    kill -9 "$pid" 2>/dev/null || true
    rm -f "$PID_FILE"
    if command -v termux-wake-unlock >/dev/null 2>&1; then
      termux-wake-unlock >/dev/null 2>&1 || true
    fi
    echo "Forge Bridge stopped."
  else
    rm -f "$PID_FILE"
    echo "Forge Bridge is not running under daemon control."
  fi
}

status_bridge() {
  if is_running; then
    if health_ok; then
      echo "RUNNING PID=$(cat "$PID_FILE") HEALTHY url=http://${FORGE_BRIDGE_HOST:-127.0.0.1}:${FORGE_BRIDGE_PORT:-38791}"
      return 0
    fi
    echo "RUNNING PID=$(cat "$PID_FILE") UNHEALTHY"
    return 1
  fi
  if health_ok; then
    echo "RUNNING EXTERNAL HEALTHY url=http://${FORGE_BRIDGE_HOST:-127.0.0.1}:${FORGE_BRIDGE_PORT:-38791}"
    return 0
  fi
  echo "STOPPED"
  return 1
}

case "${1:-start}" in
  start) start_bridge ;;
  stop) stop_bridge ;;
  restart) stop_bridge; start_bridge ;;
  status) status_bridge ;;
  logs) tail -n "${2:-80}" "$LOG_FILE" 2>/dev/null || true ;;
  *) echo "Usage: $0 {start|stop|restart|status|logs [lines]}" >&2; exit 2 ;;
esac
