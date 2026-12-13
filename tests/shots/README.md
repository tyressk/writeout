Visual audit screenshots (Linux; no backend, models or webcam): `bash tests/shots/run.sh` (~8 min, ~75 JPEGs in
`/tmp/shots/cur`). Needs Node, puppeteer-core in `~/browser-tools`, and chrome-headless-shell (`CHROME=` sets its path).
`ONLY='^car_'` for a subset, `Q='q=high'` picks the quality tier, `SCRIPT=tests/shots/desk.mjs` runs another shot
script, `PORT=` and `OUT=` let two runs share a machine.
