#!/usr/bin/env bash
# WRITE OUT: check this machine, then download the three OpenBMB models (official GGUFs from Hugging Face).
#
#   ./setup.sh                     check, then download what is missing into models/
#   SKIP_RESOURCE_CHECK=1 ./setup.sh   download even if the check says no
#
# Then build llama.cpp for your GPU (see below) and run ./play.sh.
# Windows: setup.cmd (this script also works from Git Bash: .venv/Scripts/python.exe, llama-server.exe).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
RES_ROOT="$ROOT"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WIN=1 ;; *) WIN=0 ;; esac
# shellcheck source=tools/resources.sh
. "$ROOT/tools/resources.sh"

say() { printf '[setup] %s\n' "$*"; }
HF=https://huggingface.co
# dir | repo | file | bytes (as listed on Hugging Face)
FILES=(
  "ocr|openbmb/MiniCPM-OCR-1.0-gguf|MiniCPM-OCR-1_0-Q8_0.gguf|811598432"
  "ocr|openbmb/MiniCPM-OCR-1.0-gguf|mmproj-model-f16-4x.gguf|901017536"
  "jev|openbmb/MiniCPM-OCR-Jev-gguf|MiniCPM-OCR-Jev-Q8_0.gguf|2012021120"
  "jev|openbmb/MiniCPM-OCR-Jev-gguf|mmproj-model-f16.gguf|671372416"
  "v47-1b|openbmb/MiniCPM-V-4.7-1B-gguf|MiniCPM-V-4_7-1B-Q8_0.gguf|1081517920"
  "v47-1b|openbmb/MiniCPM-V-4.7-1B-gguf|mmproj-model-f16.gguf|1110117984"
)

size_of() { stat -c %s "$1" 2>/dev/null || stat -f %z "$1" 2>/dev/null || echo 0; }

# 1. What is missing (a partial file counts for what it already has)
missing=0
for f in "${FILES[@]}"; do
  IFS='|' read -r dir repo file bytes <<<"$f"
  have=$(size_of "models/$dir/$file")
  [ "$have" -lt "$bytes" ] && missing=$((missing + bytes - have))
done

# 2. Can this machine run it at all? (before downloading anything)
check_capacity "$missing" || exit 1

# 3. Download (resumable)
command -v curl >/dev/null || { say "ERROR: curl is needed to download the models"; exit 1; }
for f in "${FILES[@]}"; do
  IFS='|' read -r dir repo file bytes <<<"$f"
  out="models/$dir/$file"
  mkdir -p "models/$dir"
  if [ "$(size_of "$out")" -ge "$bytes" ]; then say "have $out"; continue; fi
  say "downloading $repo/$file ($(awk -v b="$bytes" 'BEGIN { printf "%.1f GB", b / 1073741824 }'))"
  if ! curl -fL --retry 3 -C - -o "$out" "$HF/$repo/resolve/main/$file"; then
    say "ERROR: download failed: $repo/$file (run ./setup.sh again to resume)"; exit 1
  fi
  if [ "$(size_of "$out")" -lt "$bytes" ]; then say "ERROR: $out is incomplete (run ./setup.sh again to resume)"; exit 1; fi
done
say "models ready in models/"

# 4. Python backend
if [ $WIN = 1 ]; then
  VPY=.venv/Scripts/python.exe
  if [ ! -x $VPY ]; then
    if command -v uv >/dev/null; then uv venv -q .venv && uv pip install -q --python $VPY fastapi uvicorn httpx pillow
    else { py -3 -m venv .venv || python -m venv .venv; } && $VPY -m pip install -q fastapi uvicorn httpx pillow; fi || { say "ERROR: could not set up the Python environment"; exit 1; }
  fi
elif [ ! -x .venv/bin/python ]; then
  if command -v uv >/dev/null; then uv venv -q .venv && uv pip install -q --python .venv/bin/python fastapi uvicorn httpx pillow
  else python3 -m venv .venv && .venv/bin/pip install -q fastapi uvicorn httpx pillow; fi || { say "ERROR: could not set up the Python environment"; exit 1; }
fi
say "python backend ready (.venv)"

# 5. llama.cpp
if [ -x llama.cpp/build/bin/llama-server ] || [ -x llama.cpp/build/bin/llama-server.exe ] || command -v llama-server >/dev/null; then
  say "llama.cpp found. Run ./play.sh"
elif [ $WIN = 1 ]; then
  say "Last step: get llama.cpp for Windows, then run ./play.sh (or play.cmd)"
  say "  (setup.cmd does this) from https://github.com/ggml-org/llama.cpp/releases unzip into llama.cpp/build/bin/:"
  say "  NVIDIA: llama-*-bin-win-cuda-12.4-x64.zip + cudart-llama-bin-win-cuda-12.4-x64.zip   AMD/Intel: llama-*-bin-win-vulkan-x64.zip"
else
  say "Last step: build llama.cpp for your GPU, then run ./play.sh"
  say "  git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp"
  say "  NVIDIA: cmake -B build -DGGML_CUDA=ON   AMD/Intel: cmake -B build -DGGML_VULKAN=ON   Mac: cmake -B build"
  say "  cmake --build build --config Release -j --target llama-server"
fi
