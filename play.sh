#!/usr/bin/env bash
# WRITE OUT: start everything and open the game. First time: ./setup.sh (checks the machine, downloads the models).
# Windows: play.cmd (or this script from Git Bash: .exe paths, no --device, browser via cmd start).
#
#   ./play.sh                 start what isn't running, wait for health, open the browser
#   PORT=9000 ./play.sh       backend on another port
#   LLAMA_DEVICE=Vulkan1 ./play.sh   run the models on one GPU (llama-server --list-devices names them);
#                             default: no --device flag, llama.cpp picks
#   NO_BROWSER=1 ./play.sh    don't open a browser
#   SKIP_RESOURCE_CHECK=1     start even if there seems to be too little free memory
#
# Model servers are started ONLY if their port isn't already answering /health, and Ctrl-C
# stops ONLY what this script started (shared or systemd-managed servers keep running).
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

PORT="${PORT:-8765}"
HOST=127.0.0.1
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WIN=1 ;; *) WIN=0 ;; esac
if [ $WIN = 1 ]; then   # Git Bash on Windows: native .exe builds (CUDA picks the GPU itself)
  LLAMA="${LLAMA_SERVER:-$ROOT/llama.cpp/build/bin/llama-server.exe}"
  PY="${PYTHON:-$ROOT/.venv/Scripts/python.exe}"
else
  LLAMA="${LLAMA_SERVER:-$ROOT/llama.cpp/build/bin/llama-server}"
  PY="${PYTHON:-$ROOT/.venv/bin/python}"
fi
# No local build: a llama-server on the PATH will do (setup.sh accepts one too).
if [ -z "${LLAMA_SERVER:-}" ] && [ ! -x "$LLAMA" ] && command -v llama-server >/dev/null; then
  LLAMA="$(command -v llama-server)"
fi
LLAMA_DEVICE="${LLAMA_DEVICE-}"
LOGS="$ROOT/logs"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-240}"   # s; first model load from a cold disk is slow
mkdir -p "$LOGS"

STARTED=()       # pids we own
STARTED_NAMES=()

say() { printf '[play] %s\n' "$*"; }
# shellcheck source=tools/resources.sh
. "$ROOT/tools/resources.sh"

cleanup() {
  local rc=$?
  trap - EXIT
  if [ ${#STARTED[@]} -gt 0 ]; then
    say "stopping: ${STARTED_NAMES[*]}"
    kill "${STARTED[@]}" 2>/dev/null
    # Give them a moment to free VRAM cleanly, then insist.
    for _ in $(seq 1 20); do
      alive=0
      for p in "${STARTED[@]}"; do kill -0 "$p" 2>/dev/null && alive=1; done
      [ $alive = 0 ] && break
      sleep 0.25
    done
    kill -9 "${STARTED[@]}" 2>/dev/null
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

up() { curl -sf -m 2 "$1" >/dev/null 2>&1; }

start_llama() {  # name port model mmproj [extra args...]
  local name=$1 port=$2 model=$3 mmproj=$4; shift 4
  if up "http://$HOST:$port/health"; then
    say "$name already up on :$port (not starting it)"
    return
  fi
  if [ ! -x "$LLAMA" ]; then say "ERROR: $LLAMA not found (build llama.cpp first; ./setup.sh says how)"; exit 1; fi
  if [ ! -f "$model" ] || [ ! -f "$mmproj" ]; then say "ERROR: missing $model or $mmproj (run ./setup.sh)"; exit 1; fi
  local dev=()
  [ -n "$LLAMA_DEVICE" ] && dev=(--device "$LLAMA_DEVICE")
  # --cache-ram: llama.cpp keeps old prompts in RAM, by default up to 8 GB per server (measured: ~9 GB each)
  "$LLAMA" -m "$model" --mmproj "$mmproj" --port "$port" --host "$HOST" -ngl 99 "${dev[@]}" --cache-ram "${CACHE_RAM_MIB:-256}" "$@" \
    >"$LOGS/$name-server.log" 2>&1 &
  STARTED+=($!); STARTED_NAMES+=("$name")
  say "started $name on :$port (pid $!, log logs/$name-server.log)"
}

# Enough free memory for the servers this run will start? (servers already up, e.g. shared ones, need nothing)
need_gpu=0
up "http://$HOST:18490/health" || need_gpu=$((need_gpu + NEED_GPU_MIB_OCR))
up "http://$HOST:18499/health" || need_gpu=$((need_gpu + NEED_GPU_MIB_JEV))
up "http://$HOST:18470/health" || need_gpu=$((need_gpu + NEED_GPU_MIB_V47))
if [ "$need_gpu" -gt 0 ]; then
  check_free_now "$need_gpu" || exit 1
else
  check_free_now 0 || exit 1
fi

# Flags follow the official llama.cpp commands; see docs/MODEL_HARNESS.md.
# "--jinja --reasoning off" = official GGUF chat template, thinking off (MiniCPM-OCR
# docs/llamacpp_deploy.md; MiniCPM-V CookBook minicpm-v4_7_llamacpp.md).
start_llama ocr 18490 models/ocr/MiniCPM-OCR-1_0-Q8_0.gguf models/ocr/mmproj-model-f16-4x.gguf -c 8192 --jinja --reasoning off
# Jev: one slot with a big context; large note images overflowed a smaller one.
start_llama jev 18499 models/jev/MiniCPM-OCR-Jev-Q8_0.gguf models/jev/mmproj-model-f16.gguf -c 32768 -np 1
start_llama v47 18470 models/v47-1b/MiniCPM-V-4_7-1B-Q8_0.gguf models/v47-1b/mmproj-model-f16.gguf -c 8192 --jinja --reasoning off

URL="http://$HOST:$PORT/"
if up "${URL}api/health"; then
  say "backend already up on :$PORT (not starting it)"
else
  if [ ! -x "$PY" ]; then say "ERROR: $PY not found (python venv with fastapi, uvicorn, httpx, pillow)"; exit 1; fi
  # A second backend on another port gets its own log.
  BLOG="backend.log"; [ "$PORT" = "8765" ] || BLOG="backend-$PORT.log"
  PORT="$PORT" HOST="$HOST" "$PY" "$ROOT/server/server.py" >"$LOGS/$BLOG" 2>&1 &
  STARTED+=($!); STARTED_NAMES+=("backend")
  say "started backend on :$PORT (pid $!, log logs/$BLOG)"
fi

say "waiting for the models (up to ${HEALTH_TIMEOUT}s)..."
deadline=$((SECONDS + HEALTH_TIMEOUT))
health=""
while :; do
  health="$(curl -s -m 3 "${URL}api/health" 2>/dev/null || true)"
  if [[ "$health" == *'"ocr":true'* && "$health" == *'"jev":true'* && "$health" == *'"v47":true'* ]]; then
    break
  fi
  # A server we started that died will never come up: say so now instead of at the timeout.
  for i in "${!STARTED[@]}"; do
    if ! kill -0 "${STARTED[$i]}" 2>/dev/null; then
      say "ERROR: ${STARTED_NAMES[$i]} exited. Last log lines:"
      tail -n 15 "$LOGS/${STARTED_NAMES[$i]}"*.log 2>/dev/null
      exit 1
    fi
  done
  if [ $SECONDS -ge $deadline ]; then
    say "ERROR: not healthy after ${HEALTH_TIMEOUT}s: ${health:-backend not answering}"
    exit 1
  fi
  sleep 1
done
say "all up: $health"

if [ -z "${NO_BROWSER:-}" ] && [ $WIN = 1 ] && [ -z "${SSH_CONNECTION:-}" ]; then
  if command -v cygstart >/dev/null; then cygstart "$URL"; else cmd //c start "" "$URL" >/dev/null 2>&1 || explorer "$URL"; fi
  say "opened $URL"
elif [ -z "${NO_BROWSER:-}" ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; } && command -v xdg-open >/dev/null; then
  xdg-open "$URL" >/dev/null 2>&1 &
  say "opened $URL"
else
  say "open $URL in a browser (Chrome/Firefox; localhost so the webcam is allowed)"
fi

if [ ${#STARTED[@]} -eq 0 ]; then
  say "nothing was started by this script; exiting (everything keeps running)."
  trap - EXIT
  exit 0
fi
say "running. Ctrl-C stops: ${STARTED_NAMES[*]}"
# Stay in the foreground until Ctrl-C or one of ours dies.
while :; do
  for i in "${!STARTED[@]}"; do
    if ! kill -0 "${STARTED[$i]}" 2>/dev/null; then
      say "${STARTED_NAMES[$i]} exited unexpectedly; see logs/"
      exit 1
    fi
  done
  sleep 2
done
