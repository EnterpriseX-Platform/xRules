#!/bin/bash
# Ends what dev.sh started, and the database. The data stays.
cd "$(dirname "$0")/.." || exit 1
PID_FILE=.xrules-dev.pid

if [ -f "$PID_FILE" ]; then
  pid=$(cat "$PID_FILE")
  # the number may belong to another program by now
  if ps -p "$pid" -o command= 2>/dev/null | grep -q 'dev\.sh'; then
    kill -TERM "$pid"; while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
  fi
  rm -f "$PID_FILE"
fi
docker compose down
