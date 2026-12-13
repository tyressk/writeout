#!/usr/bin/env bash
# Linux model host (systemd). Restart only llm-ocr with extra flags (test) or the original command (restore).
# usage: restart_ocr.sh restore | restart_ocr.sh test LOGFILE <extra llama-server flags...>
set -euo pipefail
cd "$(dirname "$0")/../../.." || exit 1   # the repo root
BIN=$PWD/llama.cpp/build/bin/llama-server
ORIG="-m models/ocr/MiniCPM-OCR-1_0-Q8_0.gguf --mmproj models/ocr/mmproj-model-f16-4x.gguf -c 8192 --port 18490"
mode=$1; shift
sudo systemctl stop llm-ocr 2>/dev/null || true
sudo systemctl reset-failed llm-ocr 2>/dev/null || true
for i in $(seq 1 30); do curl -sf http://127.0.0.1:18490/health >/dev/null || break; sleep 1; done
if [ "$mode" = restore ]; then
  # the normal OCR server start, unchanged
  sudo systemd-run --unit=llm-ocr --uid=dev --gid=dev --working-directory="$PWD" \
    -p StandardOutput="file:$PWD/ocr-server.log" -p StandardError="file:$PWD/ocr-server.log" \
    $BIN $ORIG -ngl 99 --host 127.0.0.1 >/dev/null
else
  log=$1; shift
  sudo systemd-run --unit=llm-ocr --uid=dev --gid=dev --working-directory="$PWD" \
    -p StandardOutput="file:$log" -p StandardError="file:$log" \
    $BIN $ORIG -ngl 99 --host 127.0.0.1 "$@" >/dev/null
fi
for i in $(seq 1 120); do curl -sf http://127.0.0.1:18490/health >/dev/null && break; sleep 1; done
curl -sf http://127.0.0.1:18490/health && echo " ocr up" || { echo "ocr FAILED"; sudo systemctl status llm-ocr --no-pager | tail -5; }
nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader
