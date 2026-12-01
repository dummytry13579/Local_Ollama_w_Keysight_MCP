"use strict";
const token = document.querySelector('meta[name="workbench-token"]').content;
const $ = id => document.getElementById(id);
let convId = null, tools = [], busy = false, awaiting = false, mcpConnected = false;

async function api(path, body) {
  const hasBody = body !== undefined;
  const r = await fetch(path, {
    method: hasBody ? 'POST' : 'GET',
    headers: Object.assign({'X-Workbench-Token': token}, hasBody ? {'Content-Type': 'application/json'} : {}),
    body: hasBody ? JSON.stringify(body) : undefined
  });
  let d = {};
  try { d = await r.json(); } catch (e) { /* non-JSON error */ }
  if (!r.ok) throw new Error(d.error || r.statusText);
  return d;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function setStatus(id, text, state) {
  const e = $(id);
  e.textContent = text;
  e.className = 'status ' + (state || '');
}

function updateControls() {
  $('sendBtn').disabled = busy || awaiting;
  $('question').disabled = awaiting;
  $('busyMsg').textContent = busy ? 'Working… the first reply can take a while while the model loads.' :
    (awaiting ? 'Waiting for your approval above.' : '');
}

/* ------------------------------------------------------------------ status */
async function refreshStatus() {
  try {
    const d = await api('/api/status');
    const o = d.ollama;
    if (!o.reachable) setStatus('ollamaStatus', 'Ollama: not reachable (start it in WSL, port 11434)', 'bad');
    else if (!o.model_ready) setStatus('ollamaStatus', `Ollama: model ${d.model} not pulled`, 'warn');
    else setStatus('ollamaStatus', `Ollama: ${d.model} ready`, 'ok');

    mcpConnected = d.mcp.connected;
    setStatus('mcpStatus', mcpConnected ? `Keysight MCP: connected (${d.mcp.tools} tools)` : 'Keysight MCP: not connected',
      mcpConnected ? 'ok' : 'warn');
    $('keyHint').textContent = d.mcp.has_key ? 'A key is already loaded; leave blank to reuse it.' :
      'Not set in the environment. Enter it here once.';
    if (mcpConnected && !tools.length) await loadTools();

    const g = d.guides;
    setStatus('guideStatus', g.pages ? `Manuals: ${g.pages} pages` : 'Manuals: none indexed', g.pages ? 'ok' : 'warn');
    let detail = g.pages ? `${g.pages} searchable page(s) from ${g.files.join(', ')}.` : 'No readable PDFs found in userguide yet.';
    if (g.skipped.length) detail += ` No text found in: ${g.skipped.join(', ')} (may need OCR).`;
    if (g.error) detail += ' ' + g.error;
    $('guideDetail').textContent = detail;
  } catch (e) {
    setStatus('ollamaStatus', 'Status check failed: ' + e.message, 'bad');
  }
}

async function loadTools() {
  const d = await api('/api/tools');
  tools = d.tools;
  const sel = $('tools');
  sel.textContent = '';
  if (!tools.length) sel.append(el('option', '', 'Connect to load tools…'));
  tools.forEach(t => { const o = el('option', '', t.name); o.value = t.name; sel.append(o); });
  showSchema();
}

function showSchema() {
  const t = tools.find(x => x.name === $('tools').value);
  $('schema').textContent = t ? JSON.stringify(t.inputSchema || {}, null, 2) : 'No schema loaded.';
  $('description').textContent = (t && t.description) || '';
}

/* -------------------------------------------------------------- connection */
async function connect() {
  $('connectMsg').textContent = 'Connecting…';
  $('connectBtn').disabled = true;
  try {
    await api('/api/connect', {key: $('key').value});
    $('key').value = '';
    $('connectMsg').textContent = '';
    await loadTools();
  } catch (e) {
    $('connectMsg').textContent = e.message;
  } finally {
    $('connectBtn').disabled = false;
    refreshStatus();
  }
}

async function disconnect() {
  await api('/api/disconnect', {});
  tools = [];
  await loadTools();
  refreshStatus();
}

/* -------------------------------------------------------------------- chat */
function addMsg(role, text) {
  const d = el('div', 'msg ' + role);
  d.append(el('small', '', role === 'user' ? 'You' : role === 'error' ? 'Problem' : 'Assistant'), document.createTextNode(text));
  if (role === 'user') {
    const b = el('button', 'linkbtn', 'Edit & resend');
    b.onclick = () => { $('question').value = text; $('question').focus(); };
    d.append(document.createElement('br'), b);
  }
  $('chatlog').append(d);
  scrollLog();
}

function scrollLog() { $('chatlog').scrollTop = $('chatlog').scrollHeight; }

function addEvent(ev) {
  if (ev.kind === 'note') { addMsg('assistant', ev.text); return; }
  const cls = ev.kind === 'denied' ? 'denied' : (ev.ok ? '' : 'fail');
  const box = el('div', 'tool ' + cls);
  const label = ev.kind === 'denied' ? 'Denied: ' : (ev.ok ? 'Ran: ' : 'Failed: ');
  box.append(el('div', 'title', label + ev.name));
  box.append(el('pre', '', JSON.stringify(ev.arguments, null, 2)));
  if (ev.kind === 'tool') box.append(el('pre', '', ev.result));
  $('chatlog').append(box);
  scrollLog();
}

function showApproval(d) {
  awaiting = true;
  const card = el('div', 'approval');
  card.append(el('div', 'title', 'The model wants to run the following. Review before approving.'));
  d.calls.forEach(c => {
    const row = el('div', 'tool');
    const title = el('div', 'title', c.name);
    title.append(el('span', 'badge' + (c.lookup ? ' lookup' : ''),
      c.lookup ? 'lookup' : 'may control hardware'));
    row.append(title, el('pre', '', JSON.stringify(c.arguments, null, 2)));
    card.append(row);
  });
  const buttons = el('div', 'row');
  const yes = el('button', 'approve', 'Approve & run');
  const no = el('button', 'secondary', 'Deny');
  const decide = approve => {
    buttons.remove();
    card.append(el('div', 'hint', approve ? 'Approved.' : 'Denied.'));
    awaiting = false;
    turn('/api/chat/decision', {conversation_id: convId, pending_id: d.pending_id, approve});
  };
  yes.onclick = () => decide(true);
  no.onclick = () => decide(false);
  buttons.append(yes, no);
  card.append(buttons);
  $('chatlog').append(card);
  updateControls();
  scrollLog();
}

function sentNote(sent) {
  if (!Array.isArray(sent)) return;
  $('chatlog').append(el('div', 'hint', sent.length
    ? 'Instrument tools that ran successfully this step: ' + sent.join(', ')
    : 'Nothing was sent to the instrument in this step.'));
  scrollLog();
}

let lastTrimmed = 0;
function updateMeter(ctx, trimmed) {
  const m = $('memMeter');
  if (ctx && ctx.used) {
    m.textContent = `Model memory: ${(ctx.used / 1000).toFixed(1)}k of ${(ctx.limit / 1000).toFixed(1)}k tokens`;
    m.className = 'hint' + (ctx.used > 0.85 * ctx.limit ? ' warn' : '');
  } else { m.textContent = ''; m.className = 'hint'; }
  if ((trimmed || 0) > lastTrimmed) {
    $('chatlog').append(el('div', 'hint warn',
      'Older messages no longer fit the model\'s memory, so it can no longer see them. They stay visible here and in History.'));
    scrollLog();
  }
  lastTrimmed = trimmed || 0;
}

function render(d) {
  if (d.context) updateMeter(d.context, d.trimmed);
  (d.events || []).forEach(addEvent);
  if (d.type === 'answer') { addMsg('assistant', d.text); sentNote(d.sent); }
  else if (d.type === 'approval') showApproval(d);
  else if (d.type === 'error') addMsg('error', d.error);
}

async function turn(path, body) {
  busy = true; updateControls();
  try {
    const d = await api(path, body);
    convId = d.conversation_id || convId;
    store('wbConv', convId);
    render(d);
    if ($('historyCard').open) loadHistory();
  } catch (e) {
    addMsg('error', e.message);
  } finally {
    busy = false; updateControls();
  }
}

function send() {
  const q = $('question').value.trim();
  if (!q || busy || awaiting) return;
  if (!mcpConnected && !confirm('Keysight MCP is not connected, so the model can only search manuals. Send anyway?')) return;
  addMsg('user', q);
  rememberPrompt(q);
  $('question').value = '';
  turn('/api/chat', {conversation_id: convId, message: q,
                     visa: $('visa').value.trim(), auto_lookup: $('auto').checked});
}

async function resetChat() {
  if (convId) { try { await api('/api/chat/reset', {conversation_id: convId}); } catch (e) { /* ignore */ } }
  convId = null; awaiting = false; lastTrimmed = 0;
  store('wbConv', null); updateMeter(null, 0);
  $('chatlog').textContent = '';
  updateControls();
  if ($('historyCard').open) loadHistory();
}

/* ------------------------------------------------------------ tool explorer */
async function callTool() {
  const name = $('tools').value;
  if (!tools.find(t => t.name === name)) return alert('Connect and choose a tool first.');
  let args;
  try {
    args = JSON.parse($('args').value || '{}');
    if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('Use a JSON object.');
  } catch (e) { return alert('Invalid JSON: ' + e.message); }
  if (!confirm(`Call ${name} with:\n${JSON.stringify(args, null, 2)}\n\nThis may control physical equipment.`)) return;
  $('callBtn').disabled = true;
  try {
    const d = await api('/api/call', {name, arguments: args});
    $('result').textContent = d.result || '(no output)';
  } catch (e) {
    $('result').textContent = 'Error: ' + e.message;
  } finally {
    $('callBtn').disabled = false;
  }
}

/* -------------------------------------------------------------------- wiring */
$('connectBtn').onclick = connect;
$('disconnectBtn').onclick = disconnect;
$('recheckBtn').onclick = refreshStatus;
$('sendBtn').onclick = send;
$('resetBtn').onclick = resetChat;
$('callBtn').onclick = callTool;
$('tools').onchange = showSchema;
$('guideBtn').onclick = async () => { await api('/api/guides?force=1'); refreshStatus(); };
$('question').addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
});

updateControls();
refreshStatus();
setInterval(refreshStatus, 20000);

/* ===================================================== where is the request? */
const PHASE_LABEL = {idle: 'Idle. Ready for your message.', offline: 'The server is not responding.'};
let act = {phase: 'idle', detail: '', elapsed: 0}, actAt = performance.now(), actOffline = false;

function renderActivity() {
  const phase = actOffline ? 'offline' : act.phase;
  if (window.Sphere) Sphere.setPhase(phase);
  document.querySelectorAll('#pipeline .chip').forEach(c => c.classList.toggle('active', c.dataset.phase === phase));
  const t = $('activityText');
  const busy = phase !== 'idle' && phase !== 'offline';
  t.className = 'activity-text' + (busy ? ' busy' : '') + (phase === 'offline' ? ' offline' : '');
  if (busy) {
    const secs = Math.floor(act.elapsed + (performance.now() - actAt) / 1000);
    t.textContent = `${act.detail} (${secs}s)`;
  } else {
    t.textContent = PHASE_LABEL[phase];
  }
}

async function pollActivity() {
  try { act = await api('/api/activity'); actAt = performance.now(); actOffline = false; }
  catch (e) { actOffline = true; }
  renderActivity();
  setTimeout(pollActivity, 500);
}

/* ============================================================ GPU trace window */
const GPU_SAMPLES = 90;  // one per second
const gpuWin = $('gpuWin'), gpuBar = $('gpuBar'), gpuCanvas = $('gpuCanvas');
let gpuHist = [], gpuTimer = null, gpuOpen = false;

function store(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage may be blocked */ } }
function recall(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }

function clampWin() {
  const r = gpuWin.getBoundingClientRect();
  const x = Math.min(Math.max(0, r.left), Math.max(0, innerWidth - r.width));
  const y = Math.min(Math.max(0, r.top), Math.max(0, innerHeight - 40));
  gpuWin.style.left = x + 'px'; gpuWin.style.top = y + 'px';
  gpuWin.style.right = 'auto';
}

function placeWin() {
  const saved = recall('gpuWinPos');
  if (saved && typeof saved.x === 'number') {
    gpuWin.style.left = saved.x + 'px'; gpuWin.style.top = saved.y + 'px';
  } else {
    gpuWin.style.left = Math.max(10, innerWidth - 360) + 'px'; gpuWin.style.top = '84px';
  }
  clampWin();
}

function setGpuOpen(open) {
  gpuOpen = open;
  gpuWin.hidden = !open;
  $('gpuBtn').setAttribute('aria-pressed', String(open));
  store('gpuWinOpen', open);
  clearTimeout(gpuTimer);
  if (open) { placeWin(); sizeCanvas(); gpuPoll(); }
}

function sizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(50, gpuCanvas.clientWidth), h = Math.max(40, gpuCanvas.clientHeight);
  gpuCanvas.width = Math.round(w * dpr); gpuCanvas.height = Math.round(h * dpr);
  drawGpu();
}

function drawGpu() {
  const ctx = gpuCanvas.getContext('2d'), W = gpuCanvas.width, H = gpuCanvas.height;
  const css = getComputedStyle(document.documentElement);
  const dpr = window.devicePixelRatio || 1;
  ctx.clearRect(0, 0, W, H);
  ctx.font = `${10 * dpr}px system-ui, sans-serif`;
  ctx.lineWidth = 1;
  const left = 26 * dpr, top = 4 * dpr, bottom = 4 * dpr, plotW = W - left - 2 * dpr, plotH = H - top - bottom;
  ctx.strokeStyle = '#26344f'; ctx.fillStyle = '#7e8eab';
  [0, 25, 50, 75, 100].forEach(p => {
    const y = top + plotH * (1 - p / 100);
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(W, y); ctx.stroke();
    ctx.fillText(String(p), 2 * dpr, y + 3.5 * dpr);
  });
  const line = (key, color, fill) => {
    const pts = gpuHist.map((s, i) => [left + plotW * (1 - (gpuHist.length - 1 - i) / (GPU_SAMPLES - 1)), s[key]]);
    const ok = pts.filter(p => p[1] !== null);
    if (ok.length < 1) return;
    const y = v => top + plotH * (1 - Math.min(100, Math.max(0, v)) / 100);
    ctx.beginPath();
    ok.forEach((p, i) => i ? ctx.lineTo(p[0], y(p[1])) : ctx.moveTo(p[0], y(p[1])));
    ctx.strokeStyle = color; ctx.lineWidth = 2 * dpr; ctx.stroke();
    if (fill) {
      ctx.lineTo(ok[ok.length - 1][0], y(0)); ctx.lineTo(ok[0][0], y(0)); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
    }
  };
  line('mem', css.getPropertyValue('--blue').trim());
  line('util', css.getPropertyValue('--green').trim(), 'rgba(80,214,160,.15)');
}

async function gpuPoll() {
  if (!gpuOpen) return;
  try {
    const d = await api('/api/gpu');
    if (!d.available) {
      $('gpuMsg').textContent = d.error;
      $('gpuUtil').textContent = '–'; $('gpuMem').textContent = '–'; $('gpuTemp').textContent = '';
    } else {
      $('gpuMsg').textContent = '';
      $('gpuTitle').textContent = d.name;
      const mem = d.mem_total_mb ? 100 * d.mem_used_mb / d.mem_total_mb : null;
      gpuHist.push({util: d.util, mem});
      if (gpuHist.length > GPU_SAMPLES) gpuHist.shift();
      $('gpuUtil').textContent = d.util === null ? 'n/a' : Math.round(d.util) + '%';
      $('gpuMem').textContent = d.mem_total_mb ? `${(d.mem_used_mb / 1024).toFixed(1)} / ${(d.mem_total_mb / 1024).toFixed(1)} GB` : 'n/a';
      $('gpuTemp').textContent = d.temp_c === null ? '' : Math.round(d.temp_c) + ' °C';
      drawGpu();
    }
  } catch (e) {
    $('gpuMsg').textContent = 'Could not read GPU data: ' + e.message;
  }
  if (gpuOpen) gpuTimer = setTimeout(gpuPoll, 1000);
}

/* drag the window by its title bar, anywhere in the page */
let drag = null;
gpuBar.addEventListener('pointerdown', e => {
  if (e.target.closest('button')) return;
  const r = gpuWin.getBoundingClientRect();
  drag = {dx: e.clientX - r.left, dy: e.clientY - r.top};
  gpuBar.setPointerCapture(e.pointerId);
  gpuBar.classList.add('dragging');
});
gpuBar.addEventListener('pointermove', e => {
  if (!drag) return;
  gpuWin.style.left = (e.clientX - drag.dx) + 'px';
  gpuWin.style.top = (e.clientY - drag.dy) + 'px';
  clampWin();
});
const endDrag = () => {
  if (!drag) return;
  drag = null; gpuBar.classList.remove('dragging');
  const r = gpuWin.getBoundingClientRect();
  store('gpuWinPos', {x: Math.round(r.left), y: Math.round(r.top)});
};
gpuBar.addEventListener('pointerup', endDrag);
gpuBar.addEventListener('pointercancel', endDrag);

$('gpuClose').onclick = () => setGpuOpen(false);
$('gpuBtn').onclick = () => setGpuOpen(!gpuOpen);
gpuWin.addEventListener('keydown', e => { if (e.key === 'Escape') setGpuOpen(false); });
new ResizeObserver(() => { if (gpuOpen) sizeCanvas(); }).observe(gpuWin);
addEventListener('resize', () => { if (gpuOpen) clampWin(); });

pollActivity();
setInterval(renderActivity, 500);  // keeps the seconds counter moving between polls
if (recall('gpuWinOpen')) setGpuOpen(true);

/* ================================================== session restore and history */
function replay(log) {
  $('chatlog').textContent = '';
  (log || []).forEach(item => {
    if (item.role === 'user') { addMsg('user', item.text); return; }
    const d = item.data || {};
    (d.events || []).forEach(addEvent);
    if (d.type === 'answer') { addMsg('assistant', d.text); sentNote(d.sent); }
    else if (d.type === 'error') addMsg('error', d.error);
    else if (d.type === 'approval') $('chatlog').append(el('div', 'hint',
      'An approval request was open here. It was cancelled and nothing was run.'));
  });
  scrollLog();
}

async function openChat(id) {
  if (busy || awaiting) return alert('Approve or deny the pending request first, or wait for the current reply.');
  try {
    const d = await api('/api/chat/open', {conversation_id: id});
    convId = d.conversation_id; store('wbConv', convId);
    lastTrimmed = d.trimmed || 0;
    replay(d.log); updateMeter(d.context, d.trimmed);
    updateControls(); loadHistory();
    $('chatlog').scrollIntoView({behavior: 'smooth', block: 'center'});
  } catch (e) { alert(e.message); loadHistory(); }
}

async function loadHistory() {
  const box = $('historyList');
  try {
    const d = await api('/api/history');
    box.textContent = '';
    if (!d.chats.length) { box.append(el('p', 'hint', 'No saved chats yet.')); return; }
    d.chats.forEach(c => {
      const row = el('div', 'histrow' + (c.id === convId ? ' current' : ''));
      const when = new Date(c.updated * 1000).toLocaleString([], {dateStyle: 'medium', timeStyle: 'short'});
      const t = el('div', 't', c.title); t.title = c.title;
      const open = el('button', 'secondary small', c.id === convId ? 'Open (current)' : 'Open');
      open.onclick = () => openChat(c.id);
      const del = el('button', 'linkbtn del', 'Delete');
      del.onclick = async () => {
        if (!confirm('Delete this saved chat?')) return;
        await api('/api/history/delete', {conversation_id: c.id});
        if (c.id === convId) resetChat(); else loadHistory();
      };
      row.append(t, el('div', 'd', `${c.turns} msg · ${when}`), open, del);
      box.append(row);
    });
  } catch (e) { box.textContent = 'Could not load history: ' + e.message; }
}

let promptHist = [], histPos = -1;
function rememberPrompt(q) {
  promptHist = [q, ...promptHist.filter(p => p !== q)].slice(0, 50);
  histPos = -1;
}
$('question').addEventListener('input', () => { histPos = -1; });
$('question').addEventListener('keydown', e => {
  const box = $('question');
  if (e.key === 'ArrowUp' && (box.value === '' || histPos >= 0) && histPos < promptHist.length - 1) {
    e.preventDefault(); histPos++; box.value = promptHist[histPos];
  } else if (e.key === 'ArrowDown' && histPos >= 0) {
    e.preventDefault(); histPos--; box.value = histPos >= 0 ? promptHist[histPos] : '';
  }
});
$('historyCard').addEventListener('toggle', () => { if ($('historyCard').open) loadHistory(); });

(async function restoreSession() {
  try { promptHist = (await api('/api/history/prompts')).prompts || []; } catch (e) { /* optional */ }
  const id = recall('wbConv');
  if (!id) return;
  try {
    const d = await api('/api/chat/open', {conversation_id: id});
    convId = d.conversation_id; lastTrimmed = d.trimmed || 0;
    replay(d.log); updateMeter(d.context, d.trimmed);
  } catch (e) { convId = null; store('wbConv', null); }
})();

/* ============================================================== 3D process sphere */
(function () {
  const btn = $('fxBtn');
  if (!window.Sphere || !Sphere.available) { btn.hidden = true; return; }   // no WebGL: just the plain page
  const LEVELS = ['full', 'light', 'off'], NAMES = {full: 'Full', light: 'Light', off: 'Off'};
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let level = recall('sphereFx');
  if (!LEVELS.includes(level)) level = reduce ? 'off' : 'full';
  const apply = () => {
    Sphere.setQuality(level); btn.textContent = 'Sphere: ' + NAMES[level]; store('sphereFx', level);
  };
  btn.onclick = () => { level = LEVELS[(LEVELS.indexOf(level) + 1) % LEVELS.length]; apply(); };
  apply();
})();
