"""Keysight MCP Workbench: Flask back-end serving the local web UI.

Security model (the server listens on 127.0.0.1 only, but any web page open in
your browser can still try to reach it, so every request is checked):
  - Host header must be this server (blocks DNS rebinding).
  - Origin, when present, must be this server (blocks cross-site requests).
  - /api/* needs a random per-launch token that only the served page contains.
  - POST bodies must be JSON; the MCP executable path comes from config only.
"""
from __future__ import annotations

import hmac
import logging
import re
import secrets
import threading
import webbrowser

from flask import Flask, jsonify, render_template, request
from werkzeug.exceptions import HTTPException

import agent
import config
import gpu
import history
import ollama_client
from activity import ACTIVITY
from guides import GUIDES
from keysight_mcp import MCP, KeysightMCPError

app = Flask(__name__, static_folder="static", template_folder="templates")
TOKEN = secrets.token_urlsafe(32)
ALLOWED_ORIGINS = {f"http://{h}" for h in config.ALLOWED_HOSTS}
VISA_RE = re.compile(r"^[A-Za-z0-9_.:\-]{3,200}$")


# ---------------------------------------------------------------- request guard
@app.before_request
def guard():
    if request.host not in config.ALLOWED_HOSTS:
        return jsonify(error="Forbidden host."), 403
    if request.path.startswith("/api/"):
        origin = request.headers.get("Origin")
        if origin and origin not in ALLOWED_ORIGINS:
            return jsonify(error="Forbidden origin."), 403
        if not hmac.compare_digest(request.headers.get("X-Workbench-Token", ""), TOKEN):
            return jsonify(error="Missing or invalid session token. Reload the page."), 403
        if request.method == "POST" and not request.is_json:
            return jsonify(error="Content-Type must be application/json."), 415
    return None


@app.errorhandler(HTTPException)
def http_error(exc: HTTPException):
    return jsonify(error=exc.description), exc.code


def body() -> dict:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ValueError("Request body must be a JSON object.")
    return data


def fail(message: str, code: int = 400):
    return jsonify(error=message), code


# ----------------------------------------------------------------------- pages
@app.get("/")
def home():
    agent.cancel_all_pending()  # a reload loses any open approval card
    response = app.make_response(render_template("index.html", token=TOKEN, model=config.OLLAMA_MODEL))
    response.headers["Cache-Control"] = "no-store"
    return response


# ------------------------------------------------------------------------- API
@app.get("/api/status")
def status():
    return jsonify(ollama=ollama_client.status(), model=config.OLLAMA_MODEL,
                   mcp={"connected": MCP.connected, "has_key": MCP.has_key,
                        "tools": len(MCP.tools)},
                   guides=GUIDES.refresh())


@app.post("/api/connect")
def connect():
    try:
        key = body().get("key")
        with ACTIVITY.stage("mcp", "Starting the Keysight MCP server"):
            tools = MCP.connect(key if isinstance(key, str) else None)
        return jsonify(tools=tools)
    except (KeysightMCPError, ValueError) as exc:
        return fail(str(exc))


@app.post("/api/disconnect")
def disconnect():
    MCP.disconnect()
    return jsonify(ok=True)


@app.get("/api/tools")
def tools():
    return jsonify(tools=MCP.tools)


@app.post("/api/call")
def call_tool():
    """Manual tool call from the Tool explorer (the browser asks for confirmation first)."""
    try:
        data = body()
        arguments = data.get("arguments", {})
        if not isinstance(arguments, dict):
            return fail("arguments must be a JSON object.")
        name = str(data.get("name", ""))
        with ACTIVITY.stage("mcp", f"Keysight MCP is running {name} (manual call)"):
            result = MCP.call_tool(name, arguments)
        return jsonify(result=result["text"])
    except (KeysightMCPError, ValueError) as exc:
        return fail(str(exc))


@app.get("/api/activity")
def activity():
    return jsonify(ACTIVITY.snapshot())


@app.get("/api/gpu")
def gpu_usage():
    return jsonify(gpu.sample())


@app.get("/api/guides")
def guides():
    return jsonify(GUIDES.refresh(force=request.args.get("force") == "1"))


@app.post("/api/chat")
def chat():
    try:
        data = body()
        message = str(data.get("message", "")).strip()
        if not message:
            return fail("Enter a message.")
        if len(message) > 4000:
            return fail("Message is too long (4000 characters maximum).")
        visa = str(data.get("visa", "")).strip()
        if visa and not VISA_RE.match(visa):
            return fail("The VISA address contains unexpected characters.")
        conv = agent.get_conversation(data.get("conversation_id"))
        result = conv.send(message, visa, bool(data.get("auto_lookup")))
        result["conversation_id"] = conv.id
        return jsonify(result)
    except agent.AgentError as exc:
        return fail(str(exc), 409)
    except ValueError as exc:
        return fail(str(exc))


@app.post("/api/chat/decision")
def decision():
    try:
        data = body()
        conv = agent.get_conversation(data.get("conversation_id"))
        result = conv.decide(str(data.get("pending_id", "")), bool(data.get("approve")))
        result["conversation_id"] = conv.id
        return jsonify(result)
    except agent.AgentError as exc:
        return fail(str(exc), 409)
    except ValueError as exc:
        return fail(str(exc))


@app.post("/api/chat/open")
def chat_open():
    """Restore a chat (after a page reload, or from the history list)."""
    try:
        conv = agent.open_conversation(body().get("conversation_id"))
    except ValueError as exc:
        return fail(str(exc))
    if conv is None:
        return fail("That chat is no longer available.", 404)
    return jsonify(conversation_id=conv.id, log=conv.log, trimmed=conv.trimmed,
                   context={"used": conv.prompt_tokens, "limit": config.OLLAMA_NUM_CTX})


@app.get("/api/history")
def history_list():
    return jsonify(chats=history.list_all())


@app.get("/api/history/prompts")
def history_prompts():
    return jsonify(prompts=history.recent_prompts())


@app.post("/api/history/delete")
def history_delete():
    try:
        return jsonify(ok=agent.delete_conversation(body().get("conversation_id")))
    except ValueError as exc:
        return fail(str(exc))


@app.post("/api/chat/reset")
def reset():
    try:
        agent.reset_conversation(body().get("conversation_id"))
        return jsonify(ok=True)
    except ValueError as exc:
        return fail(str(exc))


# ---------------------------------------------------------------------- startup
def _auto_connect() -> None:
    try:
        MCP.connect()
    except KeysightMCPError:
        pass  # the page shows the state and lets the user retry


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.WARNING)  # the page polls; keep the console quiet
    if MCP.has_key:
        threading.Thread(target=_auto_connect, daemon=True).start()
    threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{config.PORT}")).start()
    app.run(host=config.HOST, port=config.PORT, debug=False, threaded=True)
