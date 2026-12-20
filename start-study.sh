#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${STUDY_PORT:-3741}"
echo "[study-v4] Starting local server on http://127.0.0.1:${PORT}"
exec node core-server.mjs
