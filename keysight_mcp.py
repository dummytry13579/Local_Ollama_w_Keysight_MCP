"""Persistent bridge to the Keysight MCP Server for Instrument Control.

One long-lived MCP session runs in a background thread, so instrument state that
lives inside the server (open sessions, connections) survives between calls.
All calls go through a single queue, so hardware is never driven concurrently.

The executable path comes from config only, never from a web request.
The database key is read from the KMSIC_DB_KEY environment variable, or supplied
once through connect(); it is held in memory only.
"""
from __future__ import annotations

import asyncio
import os
import threading
from concurrent.futures import Future, TimeoutError as FutureTimeout
from contextlib import AsyncExitStack
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

import config


class KeysightMCPError(RuntimeError):
    """Raised for missing configuration, connection problems or tool errors."""


def _describe(exc: BaseException) -> str:
    """Unwrap anyio/asyncio exception groups into one readable message."""
    leaves = getattr(exc, "exceptions", None)
    if leaves:
        return "; ".join(_describe(e) for e in leaves)
    return str(exc) or exc.__class__.__name__


class KeysightMCP:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._queue: asyncio.Queue | None = None
        self._runner: Future | None = None
        self._tools: list[dict[str, Any]] = []
        self._connected = False
        self._key = os.getenv("KMSIC_DB_KEY", "").strip()

    # ------------------------------------------------------------------ state
    @property
    def connected(self) -> bool:
        return self._connected

    @property
    def has_key(self) -> bool:
        return bool(self._key)

    @property
    def tools(self) -> list[dict[str, Any]]:
        return list(self._tools)

    # -------------------------------------------------------------- lifecycle
    def _params(self) -> StdioServerParameters:
        exe = config.KEYSIGHT_EXE
        if not exe.is_file():
            raise KeysightMCPError(f"Keysight MCP executable not found: {exe}")
        env = os.environ.copy()
        env["KMSIC_DB_KEY"] = self._key
        return StdioServerParameters(
            command=str(exe),
            args=["-transport", "stdio",
                  "-visa-provider", config.KEYSIGHT_VISA_PROVIDER,
                  "-log-level", config.KEYSIGHT_LOG_LEVEL],
            env=env,
        )

    def _ensure_loop(self) -> None:
        if self._loop is None:
            self._loop = asyncio.new_event_loop()
            threading.Thread(target=self._loop.run_forever, daemon=True,
                             name="keysight-mcp-loop").start()

    async def _serve(self, params: StdioServerParameters, ready: Future) -> None:
        """Owns the MCP session for its whole life (same task enters and exits it)."""
        queue: asyncio.Queue = asyncio.Queue()
        try:
            async with AsyncExitStack() as stack:
                read, write = await stack.enter_async_context(stdio_client(params))
                session = await stack.enter_async_context(ClientSession(read, write))
                await session.initialize()
                listed = await session.list_tools()
                self._tools = [{"name": t.name, "description": t.description,
                                "inputSchema": t.inputSchema} for t in listed.tools]
                self._queue = queue
                self._connected = True
                ready.set_result(True)
                while True:
                    job = await queue.get()
                    if job is None:
                        break
                    name, arguments, fut = job
                    try:
                        fut.set_result(await session.call_tool(name, arguments))
                    except Exception as exc:  # noqa: BLE001 - reported to caller
                        fut.set_exception(exc)
        except Exception as exc:  # noqa: BLE001
            if not ready.done():
                ready.set_exception(exc)
        finally:
            self._connected = False
            self._queue = None
            # Fail anything still waiting so callers never hang.
            while not queue.empty():
                job = queue.get_nowait()
                if job is not None and not job[2].done():
                    job[2].set_exception(KeysightMCPError("Keysight MCP session closed."))

    def connect(self, key: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            self._close_locked()
            if key and key.strip():
                self._key = key.strip()
            if not self._key:
                raise KeysightMCPError(
                    "KMSIC_DB_KEY is not set. Enter it in the page (it is kept in memory only).")
            params = self._params()
            self._ensure_loop()
            ready: Future = Future()
            self._runner = asyncio.run_coroutine_threadsafe(self._serve(params, ready), self._loop)
            try:
                ready.result(timeout=config.MCP_CONNECT_TIMEOUT)
            except FutureTimeout:
                self._close_locked()
                raise KeysightMCPError("Timed out starting the Keysight MCP server.") from None
            except Exception as exc:  # noqa: BLE001
                self._close_locked()
                raise KeysightMCPError(f"Could not start the Keysight MCP server: {_describe(exc)}") from exc
            return self.tools

    def disconnect(self) -> None:
        with self._lock:
            self._close_locked()

    def _close_locked(self) -> None:
        if self._loop is not None and self._queue is not None:
            self._loop.call_soon_threadsafe(self._queue.put_nowait, None)
        if self._runner is not None:
            try:
                self._runner.result(timeout=10)
            except Exception:  # noqa: BLE001
                pass
        self._runner = None
        self._queue = None
        self._connected = False
        self._tools = []

    # ------------------------------------------------------------------ calls
    def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
        if not self._connected or self._queue is None or self._loop is None:
            raise KeysightMCPError("Not connected to the Keysight MCP server. Click Connect first.")
        if name not in {t["name"] for t in self._tools}:
            raise KeysightMCPError(f"Unknown tool: {name}")
        fut: Future = Future()
        self._loop.call_soon_threadsafe(self._queue.put_nowait, (name, arguments or {}, fut))
        try:
            result = fut.result(timeout=config.MCP_CALL_TIMEOUT)
        except FutureTimeout:
            raise KeysightMCPError(
                f"Tool '{name}' timed out after {config.MCP_CALL_TIMEOUT}s. "
                "It may still be running on the instrument.") from None
        except KeysightMCPError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise KeysightMCPError(_describe(exc)) from exc

        parts = []
        for item in getattr(result, "content", []):
            text = getattr(item, "text", None)
            parts.append(text if text is not None else f"[{getattr(item, 'type', 'content')} omitted]")
        text = "\n".join(parts)
        structured = getattr(result, "structuredContent", None)
        if not text and structured is not None:
            import json
            text = json.dumps(structured, indent=2, ensure_ascii=False)
        if getattr(result, "isError", False):
            raise KeysightMCPError(text or f"Keysight tool '{name}' failed.")
        return {"text": text, "structured": structured}


MCP = KeysightMCP()
