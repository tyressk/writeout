#!/usr/bin/env bash
# Headless end-to-end playthrough (Linux; needs the 3 llama-servers, chrome-headless-shell and
# puppeteer-core in ~/browser-tools). Starts the backend on $PORT (default 8820), builds fake-webcam
# frames (synthetic marker notes + real gesture photos), drives the real game through the real models,
# writes screenshots + dump.json to /tmp/v5play/shots$TAG, then stops the backend.
#   bash server/tests/playthrough/run.sh                     # title -> end card (ramp branch)
#   FROM=p2 BRANCH=up TAG=_b bash server/tests/playthrough/run.sh   # stairs branch from P2
#   FROM=robust TAG=_r bash server/tests/playthrough/run.sh  # note swap / held note / blank / tiny note
set -u
cd "$(dirname "$0")/../../.." || exit 1   # the repo root
HERE=server/tests/playthrough
PORT=${PORT:-8820}
W=/tmp/v5play; TAG=${TAG:-}; mkdir -p $W; rm -rf $W/shots$TAG $W/profile$TAG; mkdir -p $W/shots$TAG
if curl -sf -m2 127.0.0.1:$PORT/api/health >/dev/null; then echo "port $PORT busy"; exit 1; fi
.venv/bin/python $HERE/gen_feeds.py $W/feeds "YELLOW" "GREEN DOOR NO SIGN" "THE GREEN CAGE WITH BIKES" "BIKE STORE" "KX-4R" "KR-4X" \
  "SOMEONE IS KNOCKING BEHIND THE STAIR DOOR" "STILL KNOCKING" "A TORCH AND A GLOVED HAND" > $W/feeds.log 2>&1 || { cat $W/feeds.log; exit 1; }
PORT=$PORT LOG_LEVEL=info nohup .venv/bin/python server/server.py > $W/server$TAG.log 2>&1 &
SP=$!
trap 'kill $SP 2>/dev/null; sleep 1; kill -9 $SP 2>/dev/null; pkill -f "v5play/profile" 2>/dev/null' EXIT
for i in $(seq 60); do curl -sf -m2 127.0.0.1:$PORT/api/health && break; sleep 1; done; echo
mkdir -p ~/browser-tools/v5play && cp $HERE/play.mjs ~/browser-tools/v5play/play.mjs   # node resolves puppeteer-core from there
cd ~/browser-tools
URL="http://127.0.0.1:$PORT/?dpr=0.5" FEEDS=$W/feeds OUT=$W/shots$TAG SUB=${SUB:-0.3} timeout ${TMO:-480} node v5play/play.mjs > $W/play$TAG.log 2>&1
echo "node exit $?"
grep -v '^ *[0-9.]* warn\|  tick ' $W/play$TAG.log | tail -${TAILN:-150}
