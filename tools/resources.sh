# tools/resources.sh: can this machine run WRITE OUT's three local models? Sourced by setup.sh and play.sh.
# Linux, macOS, and Git Bash on Windows (/proc/meminfo, nvidia-smi on PATH, df -Pk all work there).
#
#   check_capacity <missing_download_bytes>   before downloading: disk space, total RAM, GPU memory
#   check_free_now <need_gpu_mib>             before starting model servers: free GPU memory and RAM right now
#
# Both print a plain explanation and return 1 when the answer is no. SKIP_RESOURCE_CHECK=1 skips them.
# Numbers (measured with llama.cpp, Q8_0 models + f16 mmproj, contexts as in play.sh, loaded on the GPU):
#   OCR 1.9 GB, Jev 3.3 GB, V4.7 1B 2.1 GB of GPU memory after loading; images being read add a little on top.
# Testing: RES_FAKE_{DISK_FREE,RAM_TOTAL,RAM_AVAIL,GPU_TOTAL,GPU_FREE}_MIB override what is detected.

NEED_GPU_MIB_OCR=2100
NEED_GPU_MIB_JEV=3600
NEED_GPU_MIB_V47=2300
NEED_GPU_MIB_ALL=$((NEED_GPU_MIB_OCR + NEED_GPU_MIB_JEV + NEED_GPU_MIB_V47))   # ~8 GB
NEED_RAM_TOTAL_MIB=8192        # the backend, the browser (3D scene + webcam) and the OS
NEED_RAM_FREE_MIB=3072         # free RAM when starting
DISK_MARGIN_MIB=1024           # left over after the download
APPLE_UNIFIED_MIN_MIB=16384    # Apple silicon: GPU memory is the RAM

_res_say() { printf '[check] %s\n' "$*"; }
_gb() { awk -v m="$1" 'BEGIN { printf "%.1f GB", m / 1024 }'; }

disk_free_mib() {   # free space where the models go
  [ -n "${RES_FAKE_DISK_FREE_MIB:-}" ] && { echo "$RES_FAKE_DISK_FREE_MIB"; return; }
  df -Pk "${1:-.}" 2>/dev/null | awk 'NR == 2 { printf "%d", $4 / 1024 }'
}

ram_total_mib() {
  [ -n "${RES_FAKE_RAM_TOTAL_MIB:-}" ] && { echo "$RES_FAKE_RAM_TOTAL_MIB"; return; }
  if [ -r /proc/meminfo ]; then awk '/^MemTotal:/ { printf "%d", $2 / 1024 }' /proc/meminfo
  else sysctl -n hw.memsize 2>/dev/null | awk '{ printf "%d", $1 / 1048576 }'; fi
}

ram_avail_mib() {
  [ -n "${RES_FAKE_RAM_AVAIL_MIB:-}" ] && { echo "$RES_FAKE_RAM_AVAIL_MIB"; return; }
  if [ -r /proc/meminfo ]; then   # Git Bash/Cygwin have no MemAvailable; their MemFree is Windows' available RAM
    awk '/^MemAvailable:/ { a = $2 } /^MemFree:/ { f = $2 } END { if (a == "") a = f; if (a != "") printf "%d", a / 1024 }' /proc/meminfo
  else   # macOS: free + inactive + speculative pages
    vm_stat 2>/dev/null | awk -v ps="$(sysctl -n hw.pagesize 2>/dev/null || echo 4096)" \
      '/Pages (free|inactive|speculative)/ { gsub(/\./, "", $NF); n += $NF } END { printf "%d", n * ps / 1048576 }'
  fi
}

is_apple_silicon() { [ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ]; }

# "<total_mib> <free_mib> <name>" for the GPU with the most memory, or nothing if none was found.
gpu_mem() {
  if [ -n "${RES_FAKE_GPU_TOTAL_MIB:-}" ]; then echo "$RES_FAKE_GPU_TOTAL_MIB ${RES_FAKE_GPU_FREE_MIB:-$RES_FAKE_GPU_TOTAL_MIB} test-gpu"; return; fi
  if is_apple_silicon; then echo "$(ram_total_mib) $(ram_avail_mib) apple-unified"; return; fi
  local best_t=0 best_f=0 best_n=""
  if command -v nvidia-smi >/dev/null 2>&1; then
    while IFS=, read -r t f n; do
      t=${t// /}; f=${f// /}; n=${n%$'\r'}   # Windows nvidia-smi ends lines with CRLF
      [ -n "$t" ] && [ "$t" -gt "$best_t" ] && { best_t=$t; best_f=$f; best_n="nvidia:${n# }"; }
    done < <(nvidia-smi --query-gpu=memory.total,memory.free,name --format=csv,noheader,nounits 2>/dev/null)
  fi
  for d in /sys/class/drm/card*/device; do   # AMD (amdgpu): VRAM in bytes
    [ -r "$d/mem_info_vram_total" ] && [ -r "$d/mem_info_vram_used" ] || continue
    local t=$(( $(cat "$d/mem_info_vram_total") / 1048576 )) u=$(( $(cat "$d/mem_info_vram_used") / 1048576 ))
    [ "$t" -gt "$best_t" ] && { best_t=$t; best_f=$((t - u)); best_n="amd:${d%/device}"; }
  done
  [ "$best_t" -gt 0 ] && echo "$best_t $best_f ${best_n// /_}"
}

check_capacity() {   # $1 = bytes still to download (0 if the models are there)
  [ "${SKIP_RESOURCE_CHECK:-}" = 1 ] && { _res_say "SKIP_RESOURCE_CHECK=1: not checking this machine"; return 0; }
  local need_dl_mib=$(( (${1:-0} + 1048575) / 1048576 )) ok=1 why=()
  local disk; disk=$(disk_free_mib "${RES_ROOT:-.}")
  if [ -n "$disk" ] && [ "$need_dl_mib" -gt 0 ] && [ "$disk" -lt $((need_dl_mib + DISK_MARGIN_MIB)) ]; then
    ok=0; why+=("Disk: the models need $(_gb "$need_dl_mib") of space plus $(_gb "$DISK_MARGIN_MIB") spare; only $(_gb "$disk") is free here.")
  fi
  local rt; rt=$(ram_total_mib)
  if [ -n "$rt" ] && [ "$rt" -lt "$NEED_RAM_TOTAL_MIB" ]; then
    ok=0; why+=("Memory: this machine has $(_gb "$rt") of RAM; the game needs at least $(_gb "$NEED_RAM_TOTAL_MIB").")
  fi
  local g; g=$(gpu_mem)
  if [ -z "$g" ]; then
    ok=0; why+=("Graphics: no supported GPU found (NVIDIA, AMD, or Apple silicon). The models need a GPU with at least $(_gb "$NEED_GPU_MIB_ALL") of memory; on the CPU they are far too slow to play.")
  else
    local gt=${g%% *} name=${g##* }
    if [ "$name" = apple-unified ]; then
      [ "$gt" -lt "$APPLE_UNIFIED_MIN_MIB" ] && { ok=0; why+=("Memory: Apple silicon shares RAM with the GPU; the models plus the game need $(_gb "$APPLE_UNIFIED_MIN_MIB"), this Mac has $(_gb "$gt")."); }
    elif [ "$gt" -lt "$NEED_GPU_MIB_ALL" ]; then
      ok=0; why+=("Graphics: your GPU has $(_gb "$gt") of memory; the three models need about $(_gb "$NEED_GPU_MIB_ALL").")
    fi
  fi
  if [ $ok = 1 ]; then
    _res_say "this machine can run it (GPU ${g:+$(_gb "${g%% *}")}, RAM $(_gb "$rt")${disk:+, disk free $(_gb "$disk")})"
    return 0
  fi
  _res_say "Sorry: WRITE OUT can't run on this machine."
  for w in "${why[@]}"; do _res_say "  - $w"; done
  _res_say "Nothing was downloaded. (SKIP_RESOURCE_CHECK=1 runs anyway, at your own risk.)"
  return 1
}

check_free_now() {   # $1 = GPU memory (MiB) the servers about to start need
  [ "${SKIP_RESOURCE_CHECK:-}" = 1 ] && return 0
  local need=${1:-0} ok=1 why=()
  local ra; ra=$(ram_avail_mib)
  local g; g=$(gpu_mem)
  if [ "$need" -gt 0 ] && [ -n "$g" ]; then
    local gf; gf=$(echo "$g" | awk '{ print $2 }')
    local name=${g##* }
    if [ "$name" = apple-unified ]; then need=$((need + NEED_RAM_FREE_MIB)); fi
    if [ "$gf" -lt "$need" ]; then
      ok=0; why+=("Graphics memory: $(_gb "$gf") free, the models need about $(_gb "$need").")
    fi
  elif [ "$need" -gt 0 ]; then
    ok=0; why+=("Graphics: no supported GPU found to load the models on.")
  fi
  if [ -n "$ra" ] && [ "$ra" -lt "$NEED_RAM_FREE_MIB" ]; then
    ok=0; why+=("RAM: $(_gb "$ra") free, the game needs about $(_gb "$NEED_RAM_FREE_MIB").")
  fi
  [ $ok = 1 ] && return 0
  _res_say "Not enough free memory to start WRITE OUT right now."
  for w in "${why[@]}"; do _res_say "  - $w"; done
  _res_say "Close other programs that use a lot of memory or the GPU (games, other AI models, video editors, big browser sessions) and run it again."
  return 1
}
