#!/usr/bin/env bash
# Starts the demo API (fresh temp database, demo data) and the Vite dev server, runs the browser scenario, always stops them.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$(mktemp -d)"
cd "$ROOT"
# each server gets its own process group so the trap can stop npx AND the node process under it
DEV_DATA_DIR="$DATA" PORT=4111 SEED=demo setsid npx tsx backend/src/dev/dev-server.ts > "$DATA/api.log" 2>&1 &
API=$!
(cd frontend && VITE_API_URL=http://127.0.0.1:4111/api exec setsid npx vite --port 5173 --strictPort > "$DATA/vite.log" 2>&1) &
VITE=$!
trap 'kill -- -$API -$VITE 2>/dev/null; kill $API $VITE 2>/dev/null; rm -rf "$DATA"' EXIT
for i in $(seq 1 60); do
  curl -s -o /dev/null -H "Authorization: Bearer dev-session-token-0123456789" http://127.0.0.1:4111/api/repairs/summary \
    && curl -s -o /dev/null http://localhost:5173/ && break
  sleep 1
done
E2E_SHOTS="${E2E_SHOTS:-$ROOT/frontend/e2e/shots}" python3 "$ROOT/frontend/e2e/${E2E_SCRIPT:-repairs.e2e.py}"
