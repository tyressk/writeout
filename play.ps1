# WRITE OUT on Windows: start everything and open the game (the twin of play.sh). First time: setup.cmd.
#
#   play.cmd                        start what isn't running, wait for health, open the browser
#   $env:PORT=9000; .\play.ps1      backend on another port
#   $env:LLAMA_DEVICE='Vulkan0'     pass --device (default none: the CUDA build uses the NVIDIA GPU)
#   $env:NO_BROWSER=1               don't open a browser
#   $env:SKIP_RESOURCE_CHECK=1      start even if there seems to be too little free memory
#
# Model servers are started ONLY if their port isn't already answering /health, and Ctrl-C
# stops ONLY what this script started (servers started elsewhere keep running).
# Windows PowerShell 5.1, ASCII only.
$ErrorActionPreference = 'Stop'   # cmdlet errors stop the script; native exit codes are checked by hand

$Root = $PSScriptRoot
Set-Location $Root

function EnvOr($name, $default) {
  $v = [Environment]::GetEnvironmentVariable($name)
  if ([string]::IsNullOrEmpty($v)) { return $default }
  return $v
}
$Port = EnvOr 'PORT' '8765'
$BindHost = '127.0.0.1'
$Llama = EnvOr 'LLAMA_SERVER' "$Root\llama.cpp\build\bin\llama-server.exe"
$Device = $env:LLAMA_DEVICE
$Py = EnvOr 'PYTHON' "$Root\.venv\Scripts\python.exe"
$Logs = Join-Path $Root 'logs'
$HealthTimeout = [int](EnvOr 'HEALTH_TIMEOUT' '240')   # s; first model load from a cold disk is slow
$CacheRam = EnvOr 'CACHE_RAM_MIB' '256'
New-Item -ItemType Directory -Force $Logs | Out-Null

$Started = New-Object System.Collections.ArrayList   # @{Name; Proc; Log} we own

function Say($msg) { Write-Host "[play] $msg" }
function Up($url) { & curl.exe -sf -m 2 -o NUL $url; return ($LASTEXITCODE -eq 0) }
function Gb($mib) { ([math]::Round($mib / 1024, 1)).ToString('0.0', [Globalization.CultureInfo]::InvariantCulture) + ' GB' }

# Same numbers as tools/resources.sh.
$NeedGpuOcr = 2100; $NeedGpuJev = 3600; $NeedGpuV47 = 2300
$NeedRamFreeMib = 3072

function GpuFreeMib {   # free MiB on the NVIDIA GPU with the most memory; $null without nvidia-smi
  if (-not (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)) { return $null }
  $best = $null; $bestTotal = 0
  foreach ($line in @(& nvidia-smi.exe --query-gpu=memory.total,memory.free --format=csv,noheader,nounits)) {
    $p = "$line" -split ','
    $t = 0; $f = 0
    if ($p.Count -ge 2 -and [int]::TryParse($p[0].Trim(), [ref]$t) -and [int]::TryParse($p[1].Trim(), [ref]$f) -and $t -gt $bestTotal) {
      $bestTotal = $t; $best = $f
    }
  }
  return $best
}

function Test-FreeNow($needGpu) {   # like check_free_now in tools/resources.sh
  if ($env:SKIP_RESOURCE_CHECK -eq '1') { return $true }
  $why = @()
  if ($needGpu -gt 0) {
    $gf = GpuFreeMib
    if ($null -eq $gf) { Write-Host '[check] no nvidia-smi: free GPU memory not checked' }
    elseif ($gf -lt $needGpu) { $why += "Graphics memory: $(Gb $gf) free, the models need about $(Gb $needGpu)." }
  }
  $ra = [int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024)
  if ($ra -lt $NeedRamFreeMib) { $why += "RAM: $(Gb $ra) free, the game needs about $(Gb $NeedRamFreeMib)." }
  if ($why.Count -eq 0) { return $true }
  Write-Host '[check] Not enough free memory to start WRITE OUT right now.'
  foreach ($w in $why) { Write-Host "[check]   - $w" }
  Write-Host '[check] Close other programs that use a lot of memory or the GPU (games, other AI models, video editors, big browser sessions) and run it again.'
  return $false
}

# cmd.exe puts stdout+stderr in one log, like "> log 2>&1" in play.sh. Hidden = own console, so
# Ctrl-C here doesn't reach it; Stop-Owned kills it with its child.
function Start-Owned($name, $cmdline, $log, $what) {
  $p = Start-Process cmd.exe -ArgumentList "/d /c `"$cmdline > `"$log`" 2>&1`"" -WindowStyle Hidden -PassThru
  [void]$Started.Add(@{ Name = $name; Proc = $p; Log = $log })
  Say "started $name$what (pid $($p.Id), log logs\$(Split-Path -Leaf $log))"
}

function Stop-Owned {
  if ($Started.Count -eq 0) { return }
  $ErrorActionPreference = 'SilentlyContinue'
  Say "stopping: $(($Started | ForEach-Object { $_.Name }) -join ' ')"
  # /T takes the server with its cmd.exe; the GPU memory is freed when the process ends.
  foreach ($s in $Started) { if (-not $s.Proc.HasExited) { & taskkill.exe /PID $s.Proc.Id /T /F | Out-Null } }
}

function Start-Llama($name, $port, $model, $mmproj, [string[]]$extra) {
  if (Up "http://${BindHost}:$port/health") { Say "$name already up on :$port (not starting it)"; return }
  if (-not (Test-Path -LiteralPath $Llama -PathType Leaf)) { Say "ERROR: $Llama not found (setup.cmd downloads it)"; exit 1 }
  if (-not (Test-Path $model) -or -not (Test-Path $mmproj)) { Say "ERROR: missing $model or $mmproj (run setup.cmd)"; exit 1 }
  $a = @('-m', "`"$model`"", '--mmproj', "`"$mmproj`"", '--port', $port, '--host', $BindHost, '-ngl', '99')
  if ($Device) { $a += @('--device', $Device) }
  # --cache-ram: llama.cpp keeps old prompts in RAM, by default up to 8 GB per server (measured: ~9 GB each)
  $a += @('--cache-ram', $CacheRam) + $extra
  Start-Owned $name "`"$Llama`" $($a -join ' ')" "$Logs\$name-server.log" " on :$port"
}

function Test-AnyExited {   # a process we started that died will never come up: say so now
  foreach ($s in $Started) {
    if ($s.Proc.HasExited) {
      Say "ERROR: $($s.Name) exited. Last log lines:"
      Get-Content -LiteralPath $s.Log -Tail 15 -ErrorAction SilentlyContinue | Write-Host
      return $true
    }
  }
  return $false
}

try {
  # Enough free memory for the servers this run will start? (servers already up need nothing)
  $needGpu = 0
  if (-not (Up "http://${BindHost}:18490/health")) { $needGpu += $NeedGpuOcr }
  if (-not (Up "http://${BindHost}:18499/health")) { $needGpu += $NeedGpuJev }
  if (-not (Up "http://${BindHost}:18470/health")) { $needGpu += $NeedGpuV47 }
  if (-not (Test-FreeNow $needGpu)) { exit 1 }

  # Flags as in play.sh (source: docs/MODEL_HARNESS.md).
  Start-Llama 'ocr' 18490 'models\ocr\MiniCPM-OCR-1_0-Q8_0.gguf' 'models\ocr\mmproj-model-f16-4x.gguf' @('-c', '8192', '--jinja', '--reasoning', 'off')
  # Jev: one slot with a big context; large note images overflowed a smaller one.
  Start-Llama 'jev' 18499 'models\jev\MiniCPM-OCR-Jev-Q8_0.gguf' 'models\jev\mmproj-model-f16.gguf' @('-c', '32768', '-np', '1')
  Start-Llama 'v47' 18470 'models\v47-1b\MiniCPM-V-4_7-1B-Q8_0.gguf' 'models\v47-1b\mmproj-model-f16.gguf' @('-c', '8192', '--jinja', '--reasoning', 'off')

  $Url = "http://${BindHost}:$Port/"
  if (Up "${Url}api/health") {
    Say "backend already up on :$Port (not starting it)"
  } else {
    if (-not (Test-Path -LiteralPath $Py -PathType Leaf)) { Say "ERROR: $Py not found (setup.cmd makes the python venv)"; exit 1 }
    $env:PORT = $Port; $env:HOST = $BindHost   # inherited by the backend
    # A second backend on another port gets its own log (the running one holds backend.log open).
    $BackendLog = if ($Port -eq '8765') { "$Logs\backend.log" } else { "$Logs\backend-$Port.log" }
    Start-Owned 'backend' "`"$Py`" `"$Root\server\server.py`"" $BackendLog " on :$Port"
  }

  Say "waiting for the models (up to ${HealthTimeout}s)..."
  $deadline = (Get-Date).AddSeconds($HealthTimeout)
  while ($true) {
    $health = (& curl.exe -s -m 3 "${Url}api/health") -join ''
    if ($health -like '*"ocr":true*' -and $health -like '*"jev":true*' -and $health -like '*"v47":true*') { break }
    if (Test-AnyExited) { exit 1 }
    if ((Get-Date) -ge $deadline) {
      if (-not $health) { $health = 'backend not answering' }
      Say "ERROR: not healthy after ${HealthTimeout}s: $health"; exit 1
    }
    Start-Sleep -Seconds 1
  }
  Say "all up: $health"

  # Not over ssh (no desktop there), and a failed launch must not stop the servers (like play.sh).
  $opened = $false
  if (-not $env:NO_BROWSER -and -not $env:SSH_CONNECTION) {
    try { Start-Process $Url; $opened = $true } catch { }
  }
  if ($opened) {
    Say "opened $Url"
  } else {
    Say "open $Url in a browser (Chrome/Firefox/Edge; localhost so the webcam is allowed)"
  }

  if ($Started.Count -eq 0) {
    Say 'nothing was started by this script; exiting (everything keeps running).'
    exit 0
  }
  Say "running. Ctrl-C stops: $(($Started | ForEach-Object { $_.Name }) -join ' ')"
  # Stay in the foreground until Ctrl-C or one of ours dies.
  while ($true) {
    foreach ($s in $Started) {
      if ($s.Proc.HasExited) { Say "$($s.Name) exited unexpectedly; see logs\"; exit 1 }
    }
    Start-Sleep -Seconds 2
  }
} finally {
  Stop-Owned
}
