"""Central settings. Anything environment-specific lives here.

Override any value with an environment variable of the same name where shown.
Secrets (KMSIC_DB_KEY) are never stored in this file.
"""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
GUIDE_DIR = ROOT / "userguide"
HISTORY_DIR = Path(os.getenv("HISTORY_DIR", ROOT / "history"))  # saved chats (plain JSON files)

# --- Web server -------------------------------------------------------------
HOST = "127.0.0.1"
PORT = int(os.getenv("APP_PORT", "52101"))
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}

# --- Ollama (running inside WSL, reached through localhost forwarding) ------
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen3:8b")
OLLAMA_NUM_CTX = int(os.getenv("OLLAMA_NUM_CTX", "16384"))
OLLAMA_TIMEOUT = 300  # seconds per chat request (first call loads the model)

# --- Keysight MCP server ----------------------------------------------------
KEYSIGHT_EXE = Path(os.getenv(
    "KMSIC_SERVER_EXE",
    r"C:\Program Files\Keysight\MCP\Instrument Control\mcp-instrument-control.exe",
))
# "ks" = Keysight VISA. Use "mock" to develop without hardware.
KEYSIGHT_VISA_PROVIDER = os.getenv("KMSIC_VISA_PROVIDER", "ks")
KEYSIGHT_LOG_LEVEL = "warn"
MCP_CONNECT_TIMEOUT = 60
MCP_CALL_TIMEOUT = 120

# --- GPU monitor ------------------------------------------------------------
GPU_INDEX = int(os.getenv("GPU_INDEX", "0"))  # which GPU the trace window shows

# --- Agent behaviour --------------------------------------------------------
# Tools that only look things up. These MAY be auto-run, but only when the user
# ticks "Auto-run lookup tools" in the UI. Verify these names against the tool
# list shown in the Tool explorer before relying on them.
LOOKUP_TOOLS = {
    "resolve_commands",
    "preview_commands",
    "describe_commands",
    "search_instrument_capabilities",
}
MAX_AGENT_STEPS = 8            # model <-> tool round trips per user message
MAX_TOOL_RESULT_CHARS = 6000   # what the model sees from one tool result
UI_RESULT_CHARS = 4000         # what the browser shows from one tool result
HISTORY_CHAR_LIMIT = 40000     # older turns are dropped beyond this
MAX_CONVERSATIONS = 20
REPLY_RESERVE_TOKENS = 2048    # context kept free for the model's reply
CHARS_PER_TOKEN = 3.0          # conservative estimate for SCPI/JSON-heavy text
HISTORY_MAX_FILES = 200        # oldest saved chats are removed beyond this
