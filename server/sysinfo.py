"""sysinfo.py: this machine's resources for the game's Auto quality pick (GET /api/system, game/js/quality.js).

Best effort and cheap: psutil when installed, else /proc (Linux, WSL), sysctl (macOS), or on Windows
GlobalMemoryStatusEx and Get-CimInstance Win32_Process; nvidia-smi with a 2 s timeout for NVIDIA cards, amdgpu's
sysfs files for AMD video memory. Where the model servers run: a llama-server
process on this machine = "local" (on_gpu unless started with -ngl 0 or there is no GPU); an ssh process forwarding
the model ports = "remote". Cached 30 s; never raises.
"""
from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

MODEL_PORTS = (18490, 18499, 18470)
WINDOWS = sys.platform == "win32"
WIN_SMI = r"C:\Windows\System32\nvidia-smi.exe"
# One "Name, CommandLine" object per process (a lone process comes back as an object, not a list).
WIN_PS = ("$ProgressPreference = 'SilentlyContinue'; Get-CimInstance Win32_Process -Property Name,CommandLine"
          " | Select-Object Name,CommandLine | ConvertTo-Json -Compress")
TTL_S = 30.0
_cache: dict = {"t": -1e9, "v": None}
_lock = threading.Lock()


def _run(cmd: list[str], timeout: float = 2.0) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout,
                              creationflags=0x08000000 if WINDOWS else 0).stdout  # CREATE_NO_WINDOW
    except (OSError, subprocess.SubprocessError):
        return ""


def _int(v) -> int | None:
    try:
        return int(float(str(v).strip()))
    except ValueError:
        return None


def ram_mib() -> tuple[int | None, int | None]:
    """(total, available) RAM in MiB."""
    try:
        import psutil  # type: ignore
        vm = psutil.virtual_memory()
        return vm.total >> 20, vm.available >> 20
    except Exception:  # noqa: BLE001 - not installed / not supported
        pass
    if WINDOWS:
        return _win_ram_mib()
    try:
        info = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines() if ":" in line)
        kb = lambda k: _int(info[k].split()[0]) // 1024 if k in info else None  # noqa: E731
        return kb("MemTotal"), kb("MemAvailable")
    except OSError:
        pass
    if sys.platform == "darwin":
        return (_int(_run(["sysctl", "-n", "hw.memsize"])) or 0) >> 20 or None, None
    return None, None


def _win_ram_mib() -> tuple[int | None, int | None]:
    import ctypes

    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong)] + \
                   [(n, ctypes.c_ulonglong) for n in ("ullTotalPhys", "ullAvailPhys", "ullTotalPageFile", "ullAvailPageFile",
                                                      "ullTotalVirtual", "ullAvailVirtual", "ullAvailExtendedVirtual")]
    try:
        st = MEMORYSTATUSEX()
        st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
            return st.ullTotalPhys >> 20, st.ullAvailPhys >> 20
    except (AttributeError, OSError):
        pass
    return None, None


def gpus() -> list[dict]:
    """[{vendor, name, vram_total_mib, vram_used_mib}] for NVIDIA (nvidia-smi) and AMD (sysfs) cards."""
    out = []
    smi = shutil.which("nvidia-smi") or next((p for p in ("/usr/lib/wsl/lib/nvidia-smi", WIN_SMI) if os.path.exists(p)), None)
    if smi:
        q = _run([smi, "--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"])
        for line in q.splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) == 3:
                out.append({"vendor": "nvidia", "name": parts[0], "vram_total_mib": _int(parts[1]), "vram_used_mib": _int(parts[2])})
    drm = Path("/sys/class/drm")
    for card in sorted(drm.glob("card*")) if drm.is_dir() else []:
        if not re.fullmatch(r"card\d+", card.name):
            continue
        try:
            total = int((card / "device/mem_info_vram_total").read_text())
            used = int((card / "device/mem_info_vram_used").read_text())
        except (OSError, ValueError):
            continue
        out.append({"vendor": "amd", "name": "AMD GPU" if total >= 2 << 30 else "AMD integrated GPU",
                    "vram_total_mib": total >> 20, "vram_used_mib": used >> 20})
    return out


def processes() -> list[tuple[str, str]]:
    """(name, command line) of every visible process."""
    try:
        import psutil  # type: ignore
        res = []
        for p in psutil.process_iter(["name"]):
            name = p.info["name"] or ""
            cmd = ""
            # Command lines only where models() looks: reading all of them takes ~3 s on Windows.
            if "llama" in name.lower() or name.lower().startswith("ssh"):
                try:
                    cmd = " ".join(p.cmdline())
                except Exception:  # noqa: BLE001 - access denied / gone
                    pass
            res.append((name, cmd))
        return res
    except Exception:  # noqa: BLE001
        pass
    if WINDOWS:
        try:
            rows = json.loads(_run(["powershell", "-NoProfile", "-NonInteractive", "-Command", WIN_PS], timeout=3.0) or "[]")
        except ValueError:
            return []
        rows = [rows] if isinstance(rows, dict) else rows if isinstance(rows, list) else []
        return [(r.get("Name") or "", r.get("CommandLine") or "") for r in rows if isinstance(r, dict)]
    if os.path.isdir("/proc"):
        res = []
        for pid in os.listdir("/proc"):
            if pid.isdigit():
                try:
                    name = Path(f"/proc/{pid}/comm").read_text().strip()
                    cmd = Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace").strip()
                    res.append((name, cmd))
                except OSError:
                    pass
        return res
    return [(ln.split(None, 1)[0], ln) for ln in _run(["ps", "-axo", "comm=,args="]).splitlines() if ln.strip()]


def models(procs: list[tuple[str, str]], gpu_list: list[dict]) -> dict:
    """Where the model servers run: {where: local|remote|unknown, on_gpu, count, tunnel}."""
    # The program is llama-server: a bare/Unix path, or a Windows path, quoted when it has spaces.
    local = [c for n, c in procs if "llama-server" in n or re.match(r'(?:"[^"]*|\S*)llama-server(?:\.exe)?"?(?:\s|$)', c)]
    ports = "|".join(map(str, MODEL_PORTS))
    tunnel = any(n.startswith("ssh") and re.search(rf"-L\s*(\S+:)?({ports}):", c) for n, c in procs)
    on_gpu = False
    for c in local:
        m = re.search(r"(?:-ngl|--n-gpu-layers|--gpu-layers)[\s=]+(-?\d+)", c)
        if (m is None or int(m.group(1)) != 0) and (gpu_list or sys.platform == "darwin"):
            on_gpu = True
    where = "local" if local else "remote" if tunnel else "unknown"
    return {"where": where, "on_gpu": on_gpu, "count": len(local), "tunnel": tunnel}


def collect() -> dict:
    t0 = time.monotonic()
    total, avail = ram_mib()
    g = gpus()
    rel = platform.release().lower()
    return {
        "ok": True, "os": platform.system().lower(), "wsl": "microsoft" in rel,
        "cpu_cores": os.cpu_count(), "ram_total_mib": total, "ram_avail_mib": avail,
        "gpus": g, "models": models(processes(), g), "ms": round((time.monotonic() - t0) * 1000),
    }


def system_info(now: float | None = None) -> dict:
    """collect(), cached for TTL_S seconds. Thread-safe (the endpoint runs it in a worker thread)."""
    now = time.monotonic() if now is None else now
    with _lock:
        if _cache["v"] is not None and now - _cache["t"] < TTL_S:
            return _cache["v"]
        try:
            v = collect()
        except Exception as e:  # noqa: BLE001 - never break the page over a resource probe
            v = {"ok": False, "error": f"{type(e).__name__}: {e}", "cpu_cores": os.cpu_count(), "gpus": [], "models": {"where": "unknown"}}
        _cache.update(t=now, v=v)
        return v
