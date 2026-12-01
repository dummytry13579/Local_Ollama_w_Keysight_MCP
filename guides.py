"""Searchable index over the PDF manuals in the userguide folder.

The index is cached and rebuilt only when a PDF is added, removed or modified.
Scanned (image-only) PDFs yield no text and need OCR first.
"""
from __future__ import annotations

import math
import re
import threading
from collections import Counter
from pathlib import Path

import config

_TOKEN = re.compile(r"[a-z0-9]+")
_STOP = {"the", "and", "for", "how", "what", "with", "does", "can", "you", "use",
         "this", "that", "from", "are", "get", "set", "which", "when", "into"}


def _tokens(text: str) -> list[str]:
    return _TOKEN.findall(text.lower())


class GuideIndex:
    def __init__(self, directory: Path) -> None:
        self._dir = directory
        self._lock = threading.Lock()
        self._signature: tuple = ()
        self._pages: list[dict] = []
        self._files: list[str] = []
        self._skipped: list[str] = []
        self._df: Counter = Counter()
        self._error = ""

    def _current_signature(self) -> tuple:
        self._dir.mkdir(exist_ok=True)
        return tuple((p.name, p.stat().st_mtime_ns, p.stat().st_size)
                     for p in sorted(self._dir.glob("*.pdf")))

    def refresh(self, force: bool = False) -> dict:
        with self._lock:
            sig = self._current_signature()
            if force or sig != self._signature:
                self._rebuild(sig)
            return self.status()

    def _rebuild(self, sig: tuple) -> None:
        self._signature = sig
        self._pages, self._files, self._skipped, self._error = [], [], [], ""
        self._df = Counter()
        try:
            from pypdf import PdfReader
        except ImportError:
            self._error = "pypdf is not installed."
            return
        for path in sorted(self._dir.glob("*.pdf")):
            try:
                reader = PdfReader(str(path))
                found = 0
                for number, page in enumerate(reader.pages, 1):
                    text = (page.extract_text() or "").strip()
                    if not text:
                        continue
                    counts = Counter(t for t in _tokens(text) if len(t) > 1)
                    self._pages.append({"file": path.name, "page": number,
                                        "text": text, "counts": counts})
                    self._df.update(counts.keys())
                    found += 1
                (self._files if found else self._skipped).append(path.name)
            except Exception:  # noqa: BLE001 - one bad PDF must not break the rest
                self._skipped.append(path.name)

    def status(self) -> dict:
        return {"pages": len(self._pages), "files": list(self._files),
                "skipped": list(self._skipped), "error": self._error}

    def search(self, query: str, limit: int = 3, max_chars: int = 3000) -> list[dict]:
        self.refresh()
        terms = [t for t in set(_tokens(query)) if len(t) > 2 and t not in _STOP]
        if not terms or not self._pages:
            return []
        total = len(self._pages)
        scored = []
        for page in self._pages:
            score = 0.0
            for term in terms:
                tf = page["counts"].get(term, 0)
                if tf:
                    score += math.log(1 + total / self._df[term]) * (1 + math.log(tf))
            if score > 0:
                scored.append((score, page))
        scored.sort(key=lambda s: s[0], reverse=True)
        return [{"file": p["file"], "page": p["page"], "text": p["text"][:max_chars]}
                for _, p in scored[:limit]]


GUIDES = GuideIndex(config.GUIDE_DIR)
