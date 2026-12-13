"""GET /api/system (sysinfo.py): shape, caching, no nvidia-smi, where the models run."""
from __future__ import annotations

import sysinfo


def test_shape_and_endpoint():
    from fastapi.testclient import TestClient
    import server as SV

    sysinfo._cache.update(t=-1e9, v=None)
    r = TestClient(SV.app).get("/api/system")
    assert r.status_code == 200
    d = r.json()
    for k in ("ok", "os", "cpu_cores", "ram_total_mib", "ram_avail_mib", "gpus", "models", "ms"):
        assert k in d
    assert isinstance(d["gpus"], list)
    assert d["models"]["where"] in ("local", "remote", "unknown")
    assert d["ms"] < 3000


def test_cached(monkeypatch):
    calls = []
    monkeypatch.setattr(sysinfo, "collect", lambda: calls.append(1) or {"ok": True, "n": len(calls)})
    sysinfo._cache.update(t=-1e9, v=None)
    a = sysinfo.system_info(now=100.0)
    b = sysinfo.system_info(now=120.0)
    assert a is b and len(calls) == 1
    c = sysinfo.system_info(now=100.0 + sysinfo.TTL_S + 1)
    assert len(calls) == 2 and c["n"] == 2
    sysinfo._cache.update(t=-1e9, v=None)


def test_collect_failure_is_safe(monkeypatch):
    def boom():
        raise RuntimeError("x")
    monkeypatch.setattr(sysinfo, "collect", boom)
    sysinfo._cache.update(t=-1e9, v=None)
    d = sysinfo.system_info(now=5.0)
    assert d["ok"] is False and d["gpus"] == [] and d["models"]["where"] == "unknown"
    sysinfo._cache.update(t=-1e9, v=None)


def test_without_nvidia_smi(monkeypatch):
    monkeypatch.setattr(sysinfo.shutil, "which", lambda _n: None)
    monkeypatch.setattr(sysinfo.os.path, "exists", lambda _p: False)
    ran = []
    monkeypatch.setattr(sysinfo, "_run", lambda cmd, timeout=2.0: ran.append(cmd) or "")
    assert all(g["vendor"] != "nvidia" for g in sysinfo.gpus())
    assert not any("nvidia-smi" in " ".join(c) for c in ran)
    d = sysinfo.collect()
    assert d["ok"] and d["cpu_cores"]


def test_nvidia_smi_parsed(monkeypatch):
    monkeypatch.setattr(sysinfo.shutil, "which", lambda n: "/usr/bin/nvidia-smi" if n == "nvidia-smi" else None)
    monkeypatch.setattr(sysinfo, "_run", lambda cmd, timeout=2.0: "NVIDIA GeForce RTX 3080, 10240, 8173\n")
    g = [x for x in sysinfo.gpus() if x["vendor"] == "nvidia"]
    assert g == [{"vendor": "nvidia", "name": "NVIDIA GeForce RTX 3080", "vram_total_mib": 10240, "vram_used_mib": 8173}]


NV = [{"vendor": "nvidia", "name": "RTX 3080", "vram_total_mib": 10240, "vram_used_mib": 8000}]
LLAMA = "/home/dev/spark-s2/llama.cpp/build/bin/llama-server -m models/ocr/x.gguf --port 18490 -ngl 99 --host 127.0.0.1"
TUNNEL = "ssh -o BatchMode=yes -N -L 18490:127.0.0.1:18490 -L 18499:127.0.0.1:18499 -L 18470:127.0.0.1:18470 user@gpu-box.lan"


def test_models_local_gpu():
    m = sysinfo.models([("llama-server", LLAMA), ("bash", "bash play.sh")], NV)
    assert m == {"where": "local", "on_gpu": True, "count": 1, "tunnel": False}


def test_models_local_cpu():
    m = sysinfo.models([("llama-server", LLAMA.replace("-ngl 99", "-ngl 0"))], NV)
    assert m["where"] == "local" and m["on_gpu"] is False
    assert sysinfo.models([("llama-server", LLAMA)], [])["on_gpu"] in (False, sysinfo.sys.platform == "darwin")


def test_models_remote_tunnel():
    m = sysinfo.models([("ssh", TUNNEL), ("grep", "grep llama-server")], [])
    assert m == {"where": "remote", "on_gpu": False, "count": 0, "tunnel": True}


def test_models_unknown():
    assert sysinfo.models([("ssh", "ssh -L 8080:localhost:80 host")], [])["where"] == "unknown"


WIN_LLAMA = r'"D:\spark-s2\llama.cpp\build\bin\llama-server.exe" -m models\ocr\x.gguf --port 18490 -ngl 99 --host 127.0.0.1'
WIN_TUNNEL = r'"C:\Windows\System32\OpenSSH\ssh.exe" -N -L 18490:127.0.0.1:18490 -L 18499:127.0.0.1:18499 user@gpu-box.lan'


def test_models_windows_command_lines():
    m = sysinfo.models([("llama-server.exe", WIN_LLAMA), ("cmd.exe", "cmd /c play.cmd")], NV)
    assert m == {"where": "local", "on_gpu": True, "count": 1, "tunnel": False}
    # the command line alone (CIM can leave Name generic): quoted path with spaces, unquoted backslash path
    for c in (WIN_LLAMA, r'"C:\Program Files\llama\llama-server.exe" -m x.gguf -ngl 0', r"D:\x\llama-server.exe -m x.gguf"):
        assert sysinfo.models([("", c)], NV)["count"] == 1, c
    for c in ("findstr llama-server", r'"C:\tools\grep.exe" llama-server.exe', "notepad llama-server.log"):
        assert sysinfo.models([("", c)], NV)["count"] == 0, c
    m = sysinfo.models([("ssh.exe", WIN_TUNNEL)], NV)
    assert m["where"] == "remote" and m["tunnel"] is True


def _no_psutil(monkeypatch):
    monkeypatch.setitem(sysinfo.sys.modules, "psutil", None)   # import psutil -> ImportError
    monkeypatch.setattr(sysinfo, "WINDOWS", True)


def test_windows_ram_ctypes(monkeypatch):
    import ctypes
    _no_psutil(monkeypatch)

    def fill(ref):
        st = ref._obj
        assert st.dwLength == ctypes.sizeof(st)
        st.ullTotalPhys, st.ullAvailPhys = 32 << 30, 20 << 30
        return 1
    k32 = type("K32", (), {"GlobalMemoryStatusEx": staticmethod(fill)})
    monkeypatch.setattr(ctypes, "windll", type("WinDLL", (), {"kernel32": k32}), raising=False)
    assert sysinfo.ram_mib() == (32768, 20480)
    monkeypatch.delattr(ctypes, "windll")
    assert sysinfo.ram_mib() == (None, None)   # no windll: unknown, no exception


def test_windows_processes_cim(monkeypatch):
    _no_psutil(monkeypatch)
    out = {"v": '[{"Name":"llama-server.exe","CommandLine":%s},{"Name":"System","CommandLine":null}]'
           % __import__("json").dumps(WIN_LLAMA)}
    ran = []
    monkeypatch.setattr(sysinfo, "_run", lambda cmd, timeout=2.0: ran.append((cmd, timeout)) or out["v"])
    assert sysinfo.processes() == [("llama-server.exe", WIN_LLAMA), ("System", "")]
    assert ran[0][0][0] == "powershell" and "Win32_Process" in ran[0][0][-1] and ran[0][1] <= 5
    out["v"] = '{"Name":"ssh.exe","CommandLine":"ssh -L 18470:127.0.0.1:18470 h"}'   # one process: an object
    assert sysinfo.processes() == [("ssh.exe", "ssh -L 18470:127.0.0.1:18470 h")]
    for bad in ("", "not json", "null", "5"):   # timeout / no powershell / odd output
        out["v"] = bad
        assert sysinfo.processes() == []


def test_windows_nvidia_smi_fallback_path(monkeypatch):
    monkeypatch.setattr(sysinfo.shutil, "which", lambda _n: None)
    monkeypatch.setattr(sysinfo.os.path, "exists", lambda p: p == sysinfo.WIN_SMI)
    ran = []
    monkeypatch.setattr(sysinfo, "_run", lambda cmd, timeout=2.0: ran.append(cmd) or "NVIDIA GeForce RTX 3080, 10240, 1200\r\n")
    g = [x for x in sysinfo.gpus() if x["vendor"] == "nvidia"]
    assert ran[0][0] == r"C:\Windows\System32\nvidia-smi.exe"
    assert g == [{"vendor": "nvidia", "name": "NVIDIA GeForce RTX 3080", "vram_total_mib": 10240, "vram_used_mib": 1200}]
