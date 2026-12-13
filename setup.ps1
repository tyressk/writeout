# WRITE OUT on Windows: check this machine, download the three OpenBMB models (official GGUFs from
# Hugging Face) and a prebuilt llama.cpp, set up the python venv (the twin of setup.sh).
#
#   setup.cmd                       check, then download what is missing
#   $env:SKIP_RESOURCE_CHECK=1      download even if the check says no
#
# Then run play.cmd. Windows PowerShell 5.1, ASCII only.
$ErrorActionPreference = 'Stop'   # cmdlet errors stop the script; native exit codes are checked by hand
$ProgressPreference = 'SilentlyContinue'   # 5.1's Expand-Archive progress bar makes it many times slower
$Root = $PSScriptRoot
Set-Location $Root

function Say($m) { Write-Host "[setup] $m" }
function Check($m) { Write-Host "[check] $m" }
function Gb($mib) { ([math]::Round($mib / 1024, 1)).ToString('0.0', [Globalization.CultureInfo]::InvariantCulture) + ' GB' }

$HF = 'https://huggingface.co'
# dir | repo | file | bytes (as listed on Hugging Face; same list as setup.sh)
$Files = @(
  'ocr|openbmb/MiniCPM-OCR-1.0-gguf|MiniCPM-OCR-1_0-Q8_0.gguf|811598432'
  'ocr|openbmb/MiniCPM-OCR-1.0-gguf|mmproj-model-f16-4x.gguf|901017536'
  'jev|openbmb/MiniCPM-OCR-Jev-gguf|MiniCPM-OCR-Jev-Q8_0.gguf|2012021120'
  'jev|openbmb/MiniCPM-OCR-Jev-gguf|mmproj-model-f16.gguf|671372416'
  'v47-1b|openbmb/MiniCPM-V-4.7-1B-gguf|MiniCPM-V-4_7-1B-Q8_0.gguf|1081517920'
  'v47-1b|openbmb/MiniCPM-V-4.7-1B-gguf|mmproj-model-f16.gguf|1110117984'
)
# Same numbers as tools/resources.sh.
$NeedGpuAll = 2100 + 3600 + 2300   # ~8 GB for the three models
$NeedRamTotalMib = 8192            # the backend, the browser (3D scene + webcam) and the OS
$DiskMarginMib = 1024              # left over after the download

function SizeOf($p) { if (Test-Path -LiteralPath $p -PathType Leaf) { return [long](Get-Item -LiteralPath $p).Length }; return [long]0 }
function HasNvidia { return [bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue) }

function GpuTotalMib {   # memory of the NVIDIA GPU with the most memory, or 0
  $best = 0
  foreach ($line in @(& nvidia-smi.exe --query-gpu=memory.total --format=csv,noheader,nounits)) {
    $t = 0
    if ([int]::TryParse("$line".Trim(), [ref]$t) -and $t -gt $best) { $best = $t }
  }
  return $best
}

# 1. What is missing (a partial file counts for what it already has)
$missing = [long]0
foreach ($f in $Files) {
  $dir, $repo, $file, $bytes = $f -split '\|'
  $have = SizeOf "models\$dir\$file"
  if ($have -lt [long]$bytes) { $missing += [long]$bytes - $have }
}

# 2. Can this machine run it at all? (before downloading anything; like check_capacity in tools/resources.sh)
if ($env:SKIP_RESOURCE_CHECK -eq '1') {
  Check 'SKIP_RESOURCE_CHECK=1: not checking this machine'
} else {
  $why = @()
  $needDl = [long][math]::Ceiling($missing / 1MB)
  $disk = [long]((New-Object System.IO.DriveInfo ([IO.Path]::GetPathRoot($Root))).AvailableFreeSpace / 1MB)
  if ($needDl -gt 0 -and $disk -lt $needDl + $DiskMarginMib) {
    $why += "Disk: the models need $(Gb $needDl) of space plus $(Gb $DiskMarginMib) spare; only $(Gb $disk) is free here."
  }
  $rt = [long]((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB)
  if ($rt -lt $NeedRamTotalMib) { $why += "Memory: this machine has $(Gb $rt) of RAM; the game needs at least $(Gb $NeedRamTotalMib)." }
  $gpu = 'not measured'
  if (HasNvidia) {
    $gt = GpuTotalMib
    $gpu = Gb $gt
    if ($gt -lt $NeedGpuAll) { $why += "Graphics: your GPU has $(Gb $gt) of memory; the three models need about $(Gb $NeedGpuAll)." }
  } else {
    Check "no NVIDIA GPU found (no nvidia-smi): using the Vulkan build of llama.cpp (AMD/Intel)."
    Check "  Can't measure GPU memory here; the three models need about $(Gb $NeedGpuAll) of it. On the CPU they are far too slow to play."
  }
  if ($why.Count -gt 0) {
    Check "Sorry: WRITE OUT can't run on this machine."
    foreach ($w in $why) { Check "  - $w" }
    Check 'Nothing was downloaded. (SKIP_RESOURCE_CHECK=1 runs anyway, at your own risk.)'
    exit 1
  }
  Check "this machine can run it (GPU $gpu, RAM $(Gb $rt), disk free $(Gb $disk))"
}

# 3. Download the models (resumable)
foreach ($f in $Files) {
  $dir, $repo, $file, $bytes = $f -split '\|'
  $out = "models\$dir\$file"
  New-Item -ItemType Directory -Force "models\$dir" | Out-Null
  if ((SizeOf $out) -ge [long]$bytes) { Say "have $out"; continue }
  Say "downloading $repo/$file ($(Gb ([long]$bytes / 1MB)))"
  & curl.exe -fL --retry 3 -C - -o $out "$HF/$repo/resolve/main/$file"
  if ($LASTEXITCODE -ne 0) { Say "ERROR: download failed: $repo/$file (run setup.cmd again to resume)"; exit 1 }
  if ((SizeOf $out) -lt [long]$bytes) { Say "ERROR: $out is incomplete (run setup.cmd again to resume)"; exit 1 }
}
Say 'models ready in models\'

# 4. Python backend
$VPy = "$Root\.venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $VPy -PathType Leaf)) {
  if (Get-Command py.exe -ErrorAction SilentlyContinue) { & py.exe -3 -m venv .venv } else { & python.exe -m venv .venv }
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $VPy -PathType Leaf)) {
    Say 'ERROR: could not make the python venv (install Python 3 from python.org, with the py launcher)'; exit 1
  }
}
& $VPy -c "import importlib.util as u, sys; sys.exit(0 if all(u.find_spec(m) for m in ['fastapi', 'uvicorn', 'httpx', 'PIL', 'psutil', 'pytest']) else 1)"
if ($LASTEXITCODE -ne 0) {
  & $VPy -m pip install -q fastapi uvicorn httpx pillow psutil pytest
  if ($LASTEXITCODE -ne 0) { Say 'ERROR: could not set up the Python environment'; exit 1 }
}
Say 'python backend ready (.venv)'

# 5. llama.cpp: prebuilt release. b13081 = commit 8b8662c (the one the evals were measured on) + 1 commit,
# the nearest release build, so the servers behave as measured.
$Bin = "$Root\llama.cpp\build\bin"
if (Test-Path -LiteralPath "$Bin\llama-server.exe" -PathType Leaf) {
  Say 'llama.cpp found. Run play.cmd'
  exit 0
}
$Rel = 'https://github.com/ggml-org/llama.cpp/releases/download/b13081'
if (HasNvidia) { $zips = @('llama-b13081-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip') }
else { $zips = @('llama-b13081-bin-win-vulkan-x64.zip') }
$Dl = "$Root\llama.cpp\download"
New-Item -ItemType Directory -Force $Dl, $Bin | Out-Null
foreach ($z in $zips) {
  Say "downloading llama.cpp b13081: $z"
  & curl.exe -fL --retry 3 -C - -o "$Dl\$z" "$Rel/$z"
  if ($LASTEXITCODE -ne 0) { Say "ERROR: download failed: $z (run setup.cmd again; if it keeps failing, delete llama.cpp\download)"; exit 1 }
  # The zips are flat; if one ever has a single top folder, copy what is inside it.
  $tmp = "$Dl\unzip"
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
  Expand-Archive -LiteralPath "$Dl\$z" -DestinationPath $tmp -Force
  $src = $tmp
  $kids = @(Get-ChildItem -LiteralPath $tmp)
  if ($kids.Count -eq 1 -and $kids[0].PSIsContainer) { $src = $kids[0].FullName }
  Copy-Item -Path "$src\*" -Destination $Bin -Recurse -Force
  Remove-Item -LiteralPath $tmp -Recurse -Force
}
if (-not (Test-Path -LiteralPath "$Bin\llama-server.exe" -PathType Leaf)) { Say "ERROR: no llama-server.exe in $Bin after unzipping"; exit 1 }
Remove-Item -LiteralPath $Dl -Recurse -Force
Say 'llama.cpp ready. Run play.cmd'
