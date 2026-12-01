# Keysight MCP Workbench

A local, offline web interface for controlling Keysight instruments in plain English. A local LLM (Ollama, `qwen3:8b`) chooses tools from the **Keysight MCP Server for Instrument Control**, and **you approve every call before it touches hardware**. No terminal commands, no cloud services.

Developed on Windows with Ollama running inside WSL and an 8 GB NVIDIA RTX 2000 GPU, against a Keysight N9918B FieldFox.

> Not affiliated with or endorsed by Keysight. The Keysight MCP server and its database key are licensed and installed separately.

## Features

- **Plain-English control.** Ask for what you want; the model looks up SCPI commands, previews them, and proposes execution.
- **Approval cards.** Every tool that can affect an instrument shows its exact arguments and waits for **Approve** or **Deny**. Lookup tools can optionally auto-run.
- **Honest status.** After each answer the page lists which instrument tools actually ran (worked out by the app, not by the model's wording).
- **Process indicator.** A top bar shows where the request is now: LLM, your approval, Keysight MCP, or manual search, with a timer.
- **Process sphere.** A 3D wireframe globe glows behind the page at 60% opacity. It carries four stations (LLM, Your approval, Keysight MCP, Manuals), turns to face the active one, changes colour and pulse per stage, and sends a comet along an arc from the previous stage. Plain WebGL with no libraries, so it works offline. The **Sphere** button cycles Full, Light and Off, and Full drops to Light by itself if the GPU can't keep up.
- **3D process sphere.** A translucent (60% opacity) WebGL globe runs behind the page. It turns to face the stage the request is in, glows in that stage's colour, sends energy waves across the wireframe, and flies a packet from one stage to the next. The **Sphere: Full / Light / Off** button trades looks for GPU use (Light = lower resolution, 30 fps, no dust).
- **GPU monitor.** A draggable, resizable, closable window plots GPU load and VRAM from `nvidia-smi`.
- **Session memory.** The model remembers the whole conversation, including across page reloads, and old turns are trimmed safely when the context window fills (a memory meter shows usage).
- **Chat history.** Chats are saved to disk. Reopen and continue one, press ↑ to recall your last message, or use **Edit & resend**.
- **Manual search.** Drop searchable PDF manuals into `userguide/`; the model can search them and cite file and page.
- **Tool explorer.** Inspect tool schemas and make manual calls (with a confirmation prompt).

## How it works

```
Browser (localhost:52101)
   │  HTML/JS, per-launch token
   ▼
Flask back-end (app.py, 127.0.0.1 only)
   ├── agent.py ──► Ollama in WSL (:11434)   chat + tool calling, qwen3:8b
   ├── keysight_mcp.py ──► Keysight MCP server (stdio)  ──► instrument
   ├── guides.py ──► userguide/*.pdf         cached text index
   ├── history.py ──► history/*.json         saved chats
   └── gpu.py ──► nvidia-smi
```

One long-lived MCP session is kept so instrument state persists between calls. Calls are queued one at a time, so hardware is never driven concurrently.

## Requirements

- Windows 10/11 with Python 3 (`py -3` available)
- [Ollama](https://ollama.com) running in WSL, reachable at `127.0.0.1:11434`, with `qwen3:8b` pulled (`ollama pull qwen3:8b`)
- Keysight MCP Server for Instrument Control, with Keysight VISA, and its database key (`KMSIC_DB_KEY`)
- A browser with WebGL (current Chrome or Edge). Without it the page works normally, just without the sphere
- Optional: an NVIDIA GPU with `nvidia-smi` for the GPU monitor

## Quick start

1. Download or clone this repository.
2. Double-click **`run.bat`**. On first run it creates `.venv` and installs the dependencies, then starts the server and opens the browser.
3. In the page, enter your `KMSIC_DB_KEY` (masked, kept in memory only) and click **Connect**. If `KMSIC_DB_KEY` is already set in your Windows environment, it connects automatically.
4. Optionally enter the instrument's VISA address or IP. It is given to the model as context.
5. Chat. To stop the app, close the minimised server window.

## Typical workflow

1. Put the instrument in the mode you need (for example spectrum analyser) and tick **Auto-run lookup tools**.
2. Ask, for example: *"Set the centre frequency to 110 MHz."*
3. The model resolves the command, previews it, then proposes `execute_commands`.
4. Review the card and click **Approve & run**. The note under the answer confirms what was sent.

## Configuration

Set environment variables before launching (or edit `config.py`):

| Variable | Default | Purpose |
|---|---|---|
| `KMSIC_DB_KEY` | – | Keysight database key (or enter it in the page) |
| `KMSIC_SERVER_EXE` | `C:\Program Files\Keysight\MCP\Instrument Control\mcp-instrument-control.exe` | Server executable. Set here only, never from the browser |
| `KMSIC_VISA_PROVIDER` | `ks` | `ks` = Keysight VISA, `mock` for development without hardware |
| `APP_PORT` | `52101` | Web server port |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama address |
| `OLLAMA_MODEL` | `qwen3:8b` | Model name |
| `OLLAMA_NUM_CTX` | `16384` | Context window. Lower it (8192) if VRAM is tight |
| `GPU_INDEX` | `0` | Which GPU the monitor shows |
| `HISTORY_DIR` | `./history` | Where chats are saved |

`config.py` also holds `LOOKUP_TOOLS` (tools allowed to auto-run), the agent step limit, and timeouts. Check `LOOKUP_TOOLS` against the tool names your server actually reports in the Tool explorer.

## Safety and security

- The server listens on `127.0.0.1` only. Every request must carry the right `Host`, an allowed `Origin` if present, and a random per-launch token, so other websites open in your browser cannot drive the instrument.
- The executable path comes from configuration, never from a web request.
- The database key is held in memory only and is never written to disk or into history files.
- Tool arguments are validated against the tool's JSON schema before an approval card appears. Invalid calls go back to the model and nothing is sent.
- The tool's `confirmed` flag is set by the app only after you click Approve; the model cannot set it.
- Reloading the page cancels any open approval. Nothing is run for it.
- Saved chats are plain JSON files containing prompts, replies and instrument output. Do not commit or share the `history/` folder.

## Project layout

```
run.bat               double-click launcher (venv, dependencies, server, browser)
app.py                Flask app, request guard, API
agent.py              tool-calling loop, approvals, memory, trimming
keysight_mcp.py       persistent MCP session in a background thread
ollama_client.py      minimal Ollama client
guides.py             PDF manual index (cached)
history.py            saved chats
activity.py           "where is the request" tracker
gpu.py                nvidia-smi sampling
config.py             all settings
templates/ static/    web UI (static/sphere.js is the WebGL sphere, no libraries) (static/sphere.js is the background sphere)
test_keysight_mcp.py  stand-alone connectivity test for the MCP server
userguide/            put PDF manuals here
```

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| "Ollama: not reachable" | Start Ollama in WSL and check port 11434; set `OLLAMA_URL` if WSL localhost forwarding is off |
| Replies are slow and VRAM is near full | The model is spilling to CPU. Lower `OLLAMA_NUM_CTX`, or start Ollama with `OLLAMA_FLASH_ATTENTION=1` and `OLLAMA_KV_CACHE_TYPE=q8_0` |
| `commands has type "array", want "string"` | The server wants a JSON array *encoded as a string*. The app converts this automatically; update to the latest code |
| Command resolves to the wrong instrument mode | `resolve_commands` defaulted to a package such as `Built_in_Power_Meter`. The model is told to pass the right `application` (for example `N99xx_SA`); make sure the instrument is in that mode |
| "Nothing was sent to the instrument" | Only lookups ran. An `execute_commands` call must be approved before anything is sent |
| Sphere is slow or distracting | Click **Sphere** to switch to Light or Off. It remembers your choice |
| Sphere makes replies slower or the fan loud | It shares the GPU with Ollama. Press **Sphere** to switch to Light or Off |
| GPU window shows "nvidia-smi was not found" | Install the NVIDIA driver, or ignore the window |
| Model forgets old messages | The context window filled. Check the memory meter; start a new chat or raise `OLLAMA_NUM_CTX` if VRAM allows |

## Known limitations

- `qwen3:8b` can pick the wrong tool or stall after a lookup. Approval cards and the "what was sent" note are the safety net; `qwen3:14b` is a drop-in upgrade if you have the VRAM.
- Single-user, local use only. There is no login, by design.
- Scanned (image-only) PDFs need OCR before they are searchable.
- Automated tests are not included. The back-end, agent loop and browser UI were exercised with mocked Ollama, MCP and `nvidia-smi`; real-hardware behaviour was checked by the author on one N9918B.

## License

No license has been chosen yet. Add a `LICENSE` file before publishing.
