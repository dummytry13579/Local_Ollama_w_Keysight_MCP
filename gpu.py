"""GPU utilisation and memory sampling through nvidia-smi (installed with the NVIDIA driver).

Python runs on Windows, so this reports the whole GPU, including the memory and load
used by Ollama inside WSL. Results are cached for under a second so several callers
never spawn more than about one nvidia-smi process per second.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import threading
import time

import config

_FIELDS = "utilization.gpu,memory.used,memory.total,temperature.gpu,name"
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no console flash on Windows
_CANDIDATES = (
    r"C:\Windows\System32\nvidia-smi.exe",
    r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe",
)

_lock = threading.Lock()
_cache: dict = {}
_cache_at = 0.0


def _find_exe() -> str | None:
    found = shutil.which("nvidia-smi")
    if found:
        return found
    return next((p for p in _CANDIDATES if os.path.isfile(p)), None)


def _num(text: str) -> float | None:
    try:
        return float(text)
    except ValueError:
        return None  # nvidia-smi prints [N/A] when a value is unsupported


def _read() -> dict:
    exe = _find_exe()
    if not exe:
        return {"available": False,
                "error": "nvidia-smi was not found. It is installed with the NVIDIA driver."}
    try:
        out = subprocess.run(
            [exe, f"--id={config.GPU_INDEX}", f"--query-gpu={_FIELDS}", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=4, creationflags=_NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"available": False, "error": f"nvidia-smi failed: {exc}"}
    lines = out.stdout.strip().splitlines()
    if out.returncode != 0 or not lines:
        return {"available": False, "error": out.stderr.strip() or "nvidia-smi returned no data."}
    parts = [p.strip() for p in lines[0].split(",", 4)]
    if len(parts) < 5:
        return {"available": False, "error": f"Unexpected nvidia-smi output: {lines[0][:80]}"}
    return {"available": True, "name": parts[4], "util": _num(parts[0]),
            "mem_used_mb": _num(parts[1]), "mem_total_mb": _num(parts[2]),
            "temp_c": _num(parts[3]), "error": ""}


def sample() -> dict:
    global _cache, _cache_at
    with _lock:
        now = time.monotonic()
        if not _cache or now - _cache_at >= 0.8:
            _cache, _cache_at = _read(), now
        return dict(_cache)
