"""Tracks what the back-end is doing right now, so the page can show where a request is.

Phases: "llm" (model thinking), "approval" (waiting for the user), "mcp" (Keysight MCP
busy), "guide" (searching manuals), "idle".
Stages nest as a stack; the most recently started one is what the page displays.
"""
from __future__ import annotations

import threading
import time
from contextlib import contextmanager


class Activity:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stack: list[dict] = []
        self._next = 1

    def begin(self, phase: str, detail: str = "") -> int:
        with self._lock:
            token = self._next
            self._next += 1
            self._stack.append({"token": token, "phase": phase, "detail": detail,
                                "since": time.monotonic()})
            return token

    def end(self, token: int | None) -> None:
        if token is None:
            return
        with self._lock:
            self._stack = [e for e in self._stack if e["token"] != token]

    @contextmanager
    def stage(self, phase: str, detail: str = ""):
        token = self.begin(phase, detail)
        try:
            yield
        finally:
            self.end(token)

    def snapshot(self) -> dict:
        with self._lock:
            if not self._stack:
                return {"phase": "idle", "detail": "", "elapsed": 0.0}
            current = self._stack[-1]
            return {"phase": current["phase"], "detail": current["detail"],
                    "elapsed": round(time.monotonic() - current["since"], 1)}


ACTIVITY = Activity()
