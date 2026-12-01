"""Minimal Ollama client (standard library only)."""
from __future__ import annotations

import json
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import config


class OllamaError(RuntimeError):
    pass


def status() -> dict[str, Any]:
    """Is the server reachable and is the configured model pulled?"""
    try:
        with urlopen(Request(config.OLLAMA_URL + "/api/tags"), timeout=3) as r:
            models = json.loads(r.read()).get("models", [])
    except Exception as exc:  # noqa: BLE001
        return {"reachable": False, "model_ready": False, "error": str(exc)}
    wanted = config.OLLAMA_MODEL
    ready = any(m.get("name") == wanted or m.get("name", "").startswith(wanted + ":")
                for m in models)
    return {"reachable": True, "model_ready": ready, "error": ""}


def chat(messages: list[dict], tools: list[dict] | None = None) -> dict[str, Any]:
    """One non-streaming chat call. Returns the assistant message dict."""
    payload: dict[str, Any] = {
        "model": config.OLLAMA_MODEL,
        "messages": messages,
        "stream": False,
        "keep_alive": "30m",
        "options": {"num_ctx": config.OLLAMA_NUM_CTX, "temperature": 0.2},
    }
    if tools:
        payload["tools"] = tools
    req = Request(config.OLLAMA_URL + "/api/chat", data=json.dumps(payload).encode(),
                  headers={"Content-Type": "application/json"})
    try:
        with urlopen(req, timeout=config.OLLAMA_TIMEOUT) as r:
            data = json.loads(r.read())
            message = data.get("message", {})
            message["_prompt_tokens"] = data.get("prompt_eval_count")  # how much context was used
            return message
    except HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:300]
        raise OllamaError(f"Ollama returned HTTP {exc.code}: {detail}") from exc
    except (URLError, TimeoutError, OSError) as exc:
        raise OllamaError(
            f"Cannot reach Ollama at {config.OLLAMA_URL} ({exc}). "
            "Check that Ollama is running in WSL and listening on port 11434.") from exc
