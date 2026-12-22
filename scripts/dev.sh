#!/bin/bash
# Starts the database, the engine (50051, 50060), the backend (4000) and the Studio (3000).
# Ctrl+C, or ./scripts/stop.sh in another terminal, ends the three programs; the database goes on until stop.sh.
cd "$(dirname "$0")/.." || exit 1
PID_FILE=.xrules-dev.pid

if [ -f "$PID_FILE" ] && ps -p "$(cat "$PID_FILE")" -o command= 2>/dev/null | grep -q 'dev\.sh'; then
  echo "Already running. Stop it with ./scripts/stop.sh"; exit 1
fi
docker ps --format '{{.Names}}' | grep -qx xrules-postgres || docker compose up -d postgres || exit 1
until docker exec xrules-postgres pg_isready -U xrules -d xrulesdb >/dev/null 2>&1; do sleep 1; done

set -m   # each program gets a process group of its own, so that all it started ends with it
PIDS=()
start() { ( cd "$1" && shift && exec "$@" ) </dev/null & PIDS+=($!); }
finish() { trap - EXIT INT TERM; for p in "${PIDS[@]}"; do kill -TERM -- "-$p" 2>/dev/null; done; wait 2>/dev/null; rm -f "$PID_FILE"; exit 0; }
trap finish EXIT INT TERM
echo $$ > "$PID_FILE"

if command -v cargo >/dev/null 2>&1; then start apps/xrules-engine cargo run --bin xrules-engine
else echo "Rust (cargo) is not installed: the engine is not started, so decision tables and trees do not run"; fi
start apps/xrules-backend npm run dev
start apps/xrules-studio npm run dev
echo "Studio: http://localhost:3000"
wait
