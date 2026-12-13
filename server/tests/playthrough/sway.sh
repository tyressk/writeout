#!/usr/bin/env bash
# Linux; needs the model servers. Backend on $PORT (default 8841), headless Chrome, the note held with noise + sway (sway.mjs).
#   PORT=8841 bash server/tests/playthrough/sway.sh
set -u
cd "$(dirname "$0")/../../.." || exit 1   # the repo root
HERE=server/tests/playthrough
PORT=${PORT:-8841}
W=/tmp/fix-$PORT; rm -rf $W; mkdir -p $W/feeds $W/out
.venv/bin/python $HERE/gen_feeds.py $W/feeds "THE GREEN CAGE WITH BIKES" > $W/feeds.log 2>&1 || { cat $W/feeds.log; exit 1; }
.venv/bin/python $HERE/sway_feeds.py $W/feeds
if curl -sf -m2 127.0.0.1:$PORT/api/health >/dev/null; then echo "port $PORT busy"; exit 1; fi
PORT=$PORT nohup .venv/bin/python server/server.py > $W/server.log 2>&1 &
SP=$!
trap 'kill $SP 2>/dev/null; sleep 1; kill -9 $SP 2>/dev/null; pkill -f "fix-8841/profile" 2>/dev/null' EXIT
for i in $(seq 60); do curl -sf -m2 127.0.0.1:$PORT/api/health >/dev/null && break; sleep 1; done
mkdir -p ~/browser-tools/fixsway && cp $HERE/sway.mjs ~/browser-tools/fixsway/sway.mjs
cd ~/browser-tools
URL="http://127.0.0.1:$PORT/?dpr=0.5&start=P1_DOOR" FEEDS=$W/feeds OUT=$W/out timeout 300 node fixsway/sway.mjs 2>&1 | grep -v PAGEERROR | tail -20
