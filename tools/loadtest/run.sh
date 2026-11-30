#!/usr/bin/env bash
# Run the decision API load test and write a short report.
#   API_KEY=… SPEC=openapi.json ./run.sh [RATE] [DURATION]
# BASE_URL defaults to QA. Never point this at UAT or production.
set -euo pipefail
cd "$(dirname "$0")"
RATE="${1:-${RATE:-40}}"; DURATION="${2:-${DURATION:-3m}}"
BASE_URL="${BASE_URL:-https://xrules.oneweb.tech/xrules-api}"
case "$BASE_URL" in *uat*|*prod*|*bb.go.th*) echo "Refusing: $BASE_URL is not QA" >&2; exit 2;; esac
: "${API_KEY:?set API_KEY}"; SPEC="${SPEC:-openapi.json}"
OUT="results/$(date +%Y%m%d-%H%M%S)-r${RATE}"; mkdir -p "$OUT"
SPEC="$SPEC" BASE_URL="$BASE_URL" RATE="$RATE" DURATION="$DURATION" SUMMARY="$OUT/summary.json" \
  k6 run --quiet decision.js || true
node report.mjs "$OUT/summary.json" "$RATE" "$DURATION" "$BASE_URL" | tee "$OUT/report.md"
