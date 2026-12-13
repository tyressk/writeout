#!/usr/bin/env bash
# Visual audit screenshots (Linux). Serves game/ on :$PORT
# (static, no backend), runs $SCRIPT (default shoot.mjs) from ~/browser-tools, writes JPEGs to $OUT
# (default /tmp/shots/cur).
#   ONLY='^car_' bash tests/shots/run.sh      # a subset;  Q='q=high' adds a URL query (quality tier)
#   SCRIPT=tests/shots/desk.mjs bash tests/shots/run.sh   # another shot script (same env)
set -u
cd "$(dirname "$0")/../.." || exit 1   # the repo root
PORT=${PORT:-8791}; export OUT=${OUT:-/tmp/shots/cur}; export URL="http://127.0.0.1:$PORT/"
SCRIPT=${SCRIPT:-tests/shots/shoot.mjs}
rm -rf "$OUT"; mkdir -p "$OUT"
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "${GAMEDIR:-game}" > /tmp/shots-http-$PORT.log 2>&1 &
SP=$!; trap 'kill $SP 2>/dev/null' EXIT
for i in $(seq 20); do curl -sf -m2 "$URL" >/dev/null && break; sleep 0.5; done
mkdir -p ~/browser-tools/shots && cp tests/shots/*.mjs ~/browser-tools/shots/
cd ~/browser-tools && timeout "${TMO:-900}" node "shots/$(basename "$SCRIPT")"
