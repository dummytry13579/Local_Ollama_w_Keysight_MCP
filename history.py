"""Saves chat sessions to disk so they can be reopened, even after the app restarts.

One JSON file per chat in the history folder (plain text; it contains your prompts,
the model's replies and instrument tool output, but never the database key).
Saving never raises: a disk problem is printed to the console and the chat carries on.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading

import config

_ID = re.compile(r"^[0-9a-f]{32}$")
_lock = threading.Lock()


def valid_id(chat_id: object) -> bool:
    return isinstance(chat_id, str) and bool(_ID.match(chat_id))


def _path(chat_id: str):
    return config.HISTORY_DIR / f"{chat_id}.json"


def save(data: dict) -> None:
    tmp = None
    try:
        if not valid_id(data.get("id")):
            return
        config.HISTORY_DIR.mkdir(parents=True, exist_ok=True)
        with _lock:
            fd, tmp = tempfile.mkstemp(dir=config.HISTORY_DIR, suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, _path(data["id"]))  # atomic: never leaves a half-written file
            tmp = None
            _prune()
    except (OSError, TypeError, ValueError) as exc:
        print(f"[history] could not save chat: {exc}")
        if tmp and os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def _prune() -> None:
    files = sorted(config.HISTORY_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in files[config.HISTORY_MAX_FILES:]:
        try:
            old.unlink()
        except OSError:
            pass


def load(chat_id: object) -> dict | None:
    if not valid_id(chat_id):
        return None
    try:
        with open(_path(chat_id), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) and data.get("id") == chat_id else None
    except (OSError, ValueError):
        return None


def delete(chat_id: object) -> bool:
    if not valid_id(chat_id):
        return False
    try:
        _path(chat_id).unlink()
        return True
    except OSError:
        return False


def _newest(limit: int) -> list[dict]:
    if not config.HISTORY_DIR.is_dir():
        return []
    files = sorted(config.HISTORY_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    chats = []
    for path in files[:limit]:
        data = load(path.stem)
        if data:
            chats.append(data)
    return chats


def list_all(limit: int = 100) -> list[dict]:
    return [{"id": d["id"], "title": d.get("title") or "(untitled)", "updated": d.get("updated", 0),
             "turns": sum(1 for e in d.get("log", []) if e.get("role") == "user")}
            for d in _newest(limit)]


def recent_prompts(limit: int = 40) -> list[str]:
    """Your latest distinct messages across saved chats, newest first (for the up-arrow recall)."""
    seen, out = set(), []
    for data in _newest(15):
        for entry in reversed(data.get("log", [])):
            text = entry.get("text") if entry.get("role") == "user" else None
            if text and text not in seen:
                seen.add(text)
                out.append(text)
                if len(out) >= limit:
                    return out
    return out
