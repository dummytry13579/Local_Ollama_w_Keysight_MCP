# Development log

Main events in building this project, newest last.

## 2026-11-18: Prototype review and rebuild

**Starting point.** `test_keysight_mcp.py` proved the Keysight MCP server could be reached over stdio. A first Flask prototype (`app.py` plus a short-lived `keysight_mcp.py`) wrapped it with a single-page UI.

**Review findings, all fixed in the rebuild:**
- A real database key was written in the test file's docstring. Removed and replaced with a placeholder; the key is now read from the environment or entered in the page, and kept in memory only.
- The API accepted any site's requests and took the server executable path from the request body. Added Host, Origin and per-launch-token checks, strict JSON bodies, and moved the executable path to configuration.
- The prototype started the server without the arguments the working test used (`-transport stdio -visa-provider ks -log-level warn`), and started a new server process for every call. Replaced with one persistent MCP session and a call queue.
- Every chat message re-parsed all PDFs and sent more text than Ollama's default 4096-token context could hold. Added a cached PDF index and an explicit `num_ctx`.
- Split the single file into modules (`config`, `keysight_mcp`, `guides`, `ollama_client`, `agent`, `app`, templates and static files).

**Option B built: natural-language control.** Added a tool-calling agent: `qwen3:8b` proposes Keysight tool calls and the page shows an approval card for each. Nothing runs until you approve.

**Model choice.** `qwen3:8b` suits an 8 GB card and this approval-driven workflow. `qwen3:14b` is the first upgrade if reliability falls short, with CPU spill-over on 8 GB.

## 2026-11-19: First real-instrument fixes

- **`execute_commands` rejected the model's arguments.** The server defines `commands` as a *string* containing a JSON array; the model sent a real array. The agent now converts values to match the schema and validates arguments before showing a card, returning errors to the model instead of the user.
- **`confirmed` flag.** The tool requires explicit human approval. The model had been setting `confirmed: true` itself. The app now sets it only for the call you approve.
- Verified that the address format was not the problem: a plain IP was accepted by the server.

## 2026-11-20: Visibility, truthfulness and memory

- **Process indicator and GPU monitor.** A top bar shows whether the request is with the LLM, awaiting approval, in Keysight MCP, or searching manuals. A draggable, closable GPU trace window reads `nvidia-smi`.
- **"It said it sent the command, but it didn't."** Only `resolve_commands` (a lookup) had run. The server had defaulted to the *power meter* command set because no `application` was given. The model is now told to retry with the application matching the instrument mode, and each answer shows which instrument tools actually ran, computed from real tool results.
- First end-to-end success: instrument settings changed from the chat on an N9918B.
- **Session memory.** A page reload had been starting a new conversation and losing context. Conversations now survive reloads. Old turns are trimmed on our side (not by Ollama, which would silently cut the system prompt) and a memory meter shows context use.
- **Chat history.** Chats are saved to `history/`, can be reopened and continued, and prompts can be recalled with ↑ or **Edit & resend**.

- **Process sphere.** Added a WebGL wireframe globe as the page background (60% opacity). Four stations show where the request is; the globe turns to the active one, colours and pulses by stage, and flies a comet between stations. Quality toggle (Full, Light, Off) with automatic step-down. Panels were made translucent so it shows through.

## 2026-11-23: 3D process sphere

- Added a WebGL geodesic globe behind the page (60% opacity, no libraries, works offline). It shows the current stage: it turns to face the active station (LLM, approval, Keysight MCP, manuals), tints and pulses in that stage's colour, and sends a packet between stages. Red when the server stops responding.
- **Sphere: Full / Light / Off** button, remembered between visits, defaulting to Off for users who prefer reduced motion. Panels are translucent so the globe shows through.
- Checked in a WebGL browser with mocked services across all stages, the button cycle and reload memory. Real-GPU frame rate and its effect on Ollama were not measured.

## 2026-11-23: Sphere layout
- The globe is larger and sits left of centre, so about a third of it runs off the left edge and it overlaps the page. Station labels are kept on screen.
- Mouse tracking is wider: the globe turns about 4x further with the pointer and also slides slightly across the screen. Tunable at the top of `static/sphere.js` (`CAM`, `CENTER_X`, `CENTER_Y`, `SWAY`, `PARALLAX`).
