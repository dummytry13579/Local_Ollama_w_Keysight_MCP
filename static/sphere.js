"use strict";
/* Process sphere: a translucent 3D geodesic globe behind the page that shows where the
   request is right now. Plain WebGL, no libraries, so it works fully offline.

   - Four stations sit on the globe: LLM, Your approval, Keysight MCP, Manuals.
   - The globe turns to face the active station, which glows; energy waves ripple out
     from it across the wireframe, and a bright packet travels from the previous stage.
   - Colour and rhythm change per stage (blue LLM, amber approval, green MCP, violet
     manuals, red if the server is gone, calm blue-grey when idle).
   The page feeds it through Sphere.setPhase(); the Sphere button sets Sphere.setQuality(). */
(function () {
  const canvas = document.getElementById('sphereCanvas');
  const labelBox = document.getElementById('sphereLabels');
  const api = {available: false, phase: 'idle', setPhase() {}, setQuality() {}};
  window.Sphere = api;
  if (!canvas) return;

  let gl = null;
  try { gl = canvas.getContext('webgl', {alpha: true, premultipliedAlpha: true, antialias: true}); } catch (e) { /* none */ }
  if (!gl) return;

  /* ------------------------------------------------------------------ settings */
  const STATIONS = [  // corners of a tetrahedron: every pair 109.5 degrees apart
    {id: 'llm',      name: 'LLM',           lat: 35.26,  lon: 45,   work: 'Thinking…'},
    {id: 'approval', name: 'Your approval', lat: 35.26,  lon: -135, work: 'Waiting for you'},
    {id: 'mcp',      name: 'Keysight MCP',  lat: -35.26, lon: 135,  work: 'Working…'},
    {id: 'guide',    name: 'Manuals',       lat: -35.26, lon: -45,  work: 'Searching…'},
  ];
  const PRESET = {  // colour, wave speed (cycles/s), wave width, wave strength, base brightness, scan band
    idle:     {c: [0.55, 0.68, 0.95], speed: 0.16, width: 0.45, amp: 0.35, base: 0.58, scan: 0},
    llm:      {c: [0.42, 0.62, 1.00], speed: 0.95, width: 0.20, amp: 1.10, base: 0.74, scan: 0},
    approval: {c: [0.90, 0.72, 0.36], speed: 0.28, width: 0.50, amp: 0.90, base: 0.68, scan: 0},
    mcp:      {c: [0.31, 0.84, 0.63], speed: 1.35, width: 0.17, amp: 1.10, base: 0.80, scan: 0},
    guide:    {c: [0.70, 0.62, 1.00], speed: 0.60, width: 0.24, amp: 0.80, base: 0.74, scan: 1},
    offline:  {c: [1.00, 0.47, 0.52], speed: 0.10, width: 0.60, amp: 0.40, base: 0.42, scan: 0},
  };
  const CAM = 3.0;           // camera distance (globe radius is 1). Smaller = bigger globe
  const CENTER_X = 0.20;     // where the globe's centre sits: 0 = left edge, 0.5 = middle of the screen
  const CENTER_Y = 0.52;     // 0 = top, 1 = bottom
  const SWAY = 0.55;         // how far the globe turns to follow the mouse (radians at the screen edge)
  const PARALLAX = 0.06;     // how far the whole globe slides with the mouse (fraction of the screen)
  const FOV = 38 * Math.PI / 180;
  const QUALITY = {          // Full: sharp, 60 fps. Light: lower resolution, 30 fps, no dust
    full:  {dpr: 1.5, ms: 14, dust: true},
    light: {dpr: 1.0, ms: 33, dust: false},
  };
  let quality = 'full';

  /* ------------------------------------------------------------------- shaders */
  const COMMON = `
    uniform mat4 u_mvp; uniform mat3 u_rot; uniform vec3 u_station; uniform float u_phase;
    uniform vec2 u_wave; uniform float u_scan; uniform float u_scanAmp;
    float glowAt(vec3 dir) {
      float d = acos(clamp(dot(dir, u_station), -1.0, 1.0));
      float ph = fract(u_phase);
      float x = (d - ph * 3.4) / u_wave.x;
      float pulse = exp(-x * x) * u_wave.y * (1.0 - ph * 0.75);
      float y = (dir.y - u_scan) / 0.07;
      return pulse + exp(-y * y) * u_scanAmp;
    }
    float facingOf(vec3 p) {
      vec3 rp = u_rot * p;
      return smoothstep(-0.7, 0.7, rp.z / max(length(p), 0.001));
    }`;
  const LINE_VS = COMMON + `
    attribute vec3 a_pos; uniform float u_base; varying float v_a; varying float v_glow;
    void main() {
      float shell = smoothstep(0.6, 0.95, length(a_pos));
      v_a = u_base * mix(0.3, 1.0, facingOf(a_pos)) * mix(0.5, 1.0, shell);
      v_glow = glowAt(normalize(a_pos));
      gl_Position = u_mvp * vec4(a_pos, 1.0);
    }`;
  const LINE_FS = `precision mediump float;
    uniform vec3 u_color; varying float v_a; varying float v_glow;
    void main() {
      float a = clamp(v_a + v_glow * 0.9, 0.0, 1.0);
      vec3 col = mix(u_color, vec3(1.0), clamp(v_glow * 0.5, 0.0, 0.7));
      gl_FragColor = vec4(col * a, a);
    }`;
  const POINT_VS = COMMON + `
    attribute vec3 a_pos; attribute vec2 a_sa;
    uniform float u_useWave; uniform float u_dpr; uniform float u_focal; uniform float u_base; uniform float u_maxPt;
    varying float v_a; varying float v_soft; varying float v_glow;
    void main() {
      vec4 clip = u_mvp * vec4(a_pos, 1.0);
      float facing = facingOf(a_pos);
      float glow = u_useWave > 0.5 ? glowAt(normalize(a_pos)) : 0.0;
      gl_PointSize = min(a_sa.x * u_dpr * (u_focal / clip.w) * (1.0 + glow * 0.9), u_maxPt);
      v_a = a_sa.y * mix(0.3, 1.0, facing) * (u_useWave > 0.5 ? (0.55 + u_base) : 1.0);
      v_soft = mix(0.9, 0.12, facing);   /* far side is blurred, like depth of field */
      v_glow = glow;
      gl_Position = clip;
    }`;
  const POINT_FS = `precision mediump float;
    uniform vec3 u_color; varying float v_a; varying float v_soft; varying float v_glow;
    void main() {
      vec2 p = gl_PointCoord * 2.0 - 1.0;
      float r = length(p);
      if (r > 1.0) discard;
      float core = 1.0 - smoothstep(1.0 - v_soft - 0.05, 1.0, r);
      float halo = exp(-r * r * 2.5) * 0.6;
      float a = clamp((core * 0.8 + halo) * v_a + v_glow * halo * 0.8, 0.0, 1.0);
      vec3 col = mix(u_color, vec3(1.0), clamp(v_glow * 0.6 + core * 0.35, 0.0, 0.85));
      gl_FragColor = vec4(col * a, a);
    }`;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function program(vs, fs, names) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    names.forEach(n => { u[n] = gl.getUniformLocation(p, n); });
    return {p, u};
  }

  let lineProg, pointProg;
  try {
    const shared = ['u_mvp', 'u_rot', 'u_station', 'u_phase', 'u_wave', 'u_scan', 'u_scanAmp', 'u_base', 'u_color'];
    lineProg = program(LINE_VS, LINE_FS, shared);
    pointProg = program(POINT_VS, POINT_FS, shared.concat(['u_useWave', 'u_dpr', 'u_focal', 'u_maxPt']));
  } catch (e) { console.warn('Process sphere disabled:', e.message); return; }

  /* ------------------------------------------------------------------ geometry */
  let seed = 20261123;
  const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const norm = v => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const rad = d => d * Math.PI / 180;
  const fromLatLon = (lat, lon) => [Math.cos(rad(lat)) * Math.sin(rad(lon)), Math.sin(rad(lat)), Math.cos(rad(lat)) * Math.cos(rad(lon))];

  function icosphere(level) {
    const t = (1 + Math.sqrt(5)) / 2;
    const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
               [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(norm);
    let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6],
             [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10],
             [8, 6, 7], [9, 8, 1]];
    for (let l = 0; l < level; l++) {
      const cache = new Map();
      const mid = (a, b) => {
        const k = a < b ? a + '_' + b : b + '_' + a;
        if (cache.has(k)) return cache.get(k);
        v.push(norm([(v[a][0] + v[b][0]) / 2, (v[a][1] + v[b][1]) / 2, (v[a][2] + v[b][2]) / 2]));
        cache.set(k, v.length - 1); return v.length - 1;
      };
      const nf = [];
      for (const [a, b, c] of f) {
        const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
        nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
      }
      f = nf;
    }
    const seen = new Set(), edges = [];
    for (const [a, b, c] of f) for (const [i, j] of [[a, b], [b, c], [c, a]]) {
      const k = i < j ? i + '_' + j : j + '_' + i;
      if (!seen.has(k)) { seen.add(k); edges.push([i, j]); }
    }
    return {v, edges};
  }

  const lines = [], dots = [];  // lines: x y z per end; dots: x y z size alpha
  const scale = (p, r) => [p[0] * r, p[1] * r, p[2] * r];
  const outer = icosphere(2), mid = icosphere(1);
  outer.edges.forEach(([i, j]) => lines.push(...outer.v[i], ...outer.v[j]));
  mid.edges.forEach(([i, j]) => lines.push(...scale(mid.v[i], 0.62), ...scale(mid.v[j], 0.62)));
  [0, 52, -52].forEach(lat => {            // orbit rings round the shell
    for (let k = 0; k < 96; k++) {
      lines.push(...scale(fromLatLon(lat, k * 360 / 96), 1.0), ...scale(fromLatLon(lat, (k + 1) * 360 / 96), 1.0));
    }
  });
  outer.v.forEach(p => dots.push(...p, 2.2 + Math.pow(rnd(), 3) * 6, 1));              // shell nodes, a few big
  mid.v.forEach(p => dots.push(...scale(p, 0.62), 2.2, 0.8));
  for (let lat = -70; lat <= 70; lat += 10) {                                         // dotted inner rings
    if (lat === 0) continue;
    const n = Math.max(6, Math.round(54 * Math.cos(rad(lat))));
    for (let k = 0; k < n; k++) dots.push(...scale(fromLatLon(lat, k * 360 / n), 0.8), 1.7, 0.7);
  }
  const dustStart = dots.length / 5;
  for (let k = 0; k < 170; k++) {                                                      // drifting dust
    const p = norm([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5]), r = 1.5 + rnd() * 1.3;
    dots.push(...scale(p, r), 1.2 + rnd() * 1.4, 0.5);
  }

  const lineBuf = gl.createBuffer(), dotBuf = gl.createBuffer(), dynBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf);  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dots), gl.STATIC_DRAW);
  const lineCount = lines.length / 3, dotCount = dots.length / 5;
  const maxPt = Math.min(96, gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]);

  /* ---------------------------------------------------------------------- maths */
  const rotXY = (a, b) => {   // Rx(a) * Ry(b), column-major 4x4
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    return [cb, sa * sb, -ca * sb, 0,  0, ca, sa, 0,  sb, -sa * cb, ca * cb, 0,  0, 0, 0, 1];
  };
  const mul = (a, b) => { const o = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o; };
  const wrap = x => ((x + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;

  /* ---------------------------------------------------------------------- state */
  const S = {yaw: 0.6, pitch: 0.3, t: 0, wavePhase: 0, c: PRESET.idle.c.slice(), speed: 0.16, width: 0.45,
             amp: 0.35, base: 0.42, scan: 0, scanAmp: 0, sway: 0, px: 0, py: 0, station: norm([0.3, 0.5, 0.8])};
  const glow = {llm: 0, approval: 0, mcp: 0, guide: 0}, flash = {llm: 0, approval: 0, mcp: 0, guide: 0};
  const packets = [];
  const mouse = {x: 0, y: 0};
  let phase = 'idle', enabled = false, raf = 0, last = 0, W = 1, H = 1, dpr = 1;

  const labels = {};
  STATIONS.forEach(s => {
    if (!labelBox) return;
    const d = document.createElement('div'); d.className = 'slabel'; d.textContent = s.name;
    labelBox.append(d); labels[s.id] = {el: d, text: s.name};
  });

  function setPhase(next) {
    if (next === phase) return;
    const prev = phase; phase = next; api.phase = next;
    const a = STATIONS.find(s => s.id === prev), b = STATIONS.find(s => s.id === next);
    if (a && b) packets.push({from: fromLatLon(a.lat, a.lon), to: fromLatLon(b.lat, b.lon), t: 0, dur: 0.95, id: b.id});
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, QUALITY[quality].dpr);
    W = Math.max(1, Math.round(window.innerWidth)); H = Math.max(1, Math.round(window.innerHeight));
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  /* ----------------------------------------------------------------- the frame */
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now - last < QUALITY[quality].ms - 2) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; S.t += dt;
    const k = r => 1 - Math.exp(-dt * r);
    const preset = PRESET[phase] || PRESET.idle, active = STATIONS.find(s => s.id === phase);

    // ease colour and rhythm toward the current stage
    for (let i = 0; i < 3; i++) S.c[i] += (preset.c[i] - S.c[i]) * k(3);
    S.speed += (preset.speed - S.speed) * k(3); S.width += (preset.width - S.width) * k(3);
    S.amp += (preset.amp - S.amp) * k(3);
    S.base += (preset.base * (phase === 'offline' ? 0.7 + 0.3 * Math.sin(S.t * 13) : 1) - S.base) * k(6);
    S.scanAmp += (preset.scan * 0.9 - S.scanAmp) * k(3);
    S.scan = Math.sin(S.t * 0.9);
    S.wavePhase += dt * S.speed;

    // turn the globe to face the active station (or drift when idle)
    if (active) {
      const ty = -rad(active.lon) + Math.sin(S.t * 0.45) * 0.07 + mouse.x * SWAY;
      const tp = rad(active.lat) * 0.85 + Math.cos(S.t * 0.37) * 0.04 + mouse.y * SWAY * 0.7;
      S.yaw = wrap(S.yaw + wrap(ty - S.yaw) * k(2.4)); S.pitch += (tp - S.pitch) * k(2.4);
    } else {
      S.yaw = wrap(S.yaw + dt * 0.10 + (mouse.x * SWAY - S.sway) * k(2.4));
      S.sway = mouse.x * SWAY;
      S.pitch += (0.28 + Math.sin(S.t * 0.2) * 0.08 + mouse.y * SWAY * 0.7 - S.pitch) * k(1.5);
    }

    // where the energy waves start from
    const target = active ? fromLatLon(active.lat, active.lon)
                          : norm([Math.sin(S.t * 0.15), Math.sin(S.t * 0.11) * 0.8, Math.cos(S.t * 0.15)]);
    S.station = norm(S.station.map((v, i) => v + (target[i] - v) * k(5)));

    STATIONS.forEach(s => {
      glow[s.id] += ((s.id === phase ? 1 : 0) - glow[s.id]) * k(6);
      flash[s.id] = Math.max(0, flash[s.id] - dt * 1.6);
    });

    // camera
    const aspect = W / H;
    const dist = CAM / Math.min(1, aspect * 1.05);          // keep the globe inside narrow windows
    const f = 1 / Math.tan(FOV / 2), near = 0.5, far = 20;
    S.px += (mouse.x * PARALLAX - S.px) * k(2); S.py += (mouse.y * PARALLAX - S.py) * k(2);
    const ox = (CENTER_X * 2 - 1) + S.px * 2, oy = -(CENTER_Y * 2 - 1) - S.py * 2;   // shift in screen units
    const proj = [f / aspect, 0, 0, 0,  0, f, 0, 0,  -ox, -oy, (far + near) / (near - far), -1,  0, 0, 2 * far * near / (near - far), 0];
    const rot = rotXY(S.pitch, S.yaw);
    const view = rot.slice(); view[14] = -dist;               // rotate, then push away from the camera
    const mvp = mul(proj, view);
    const rot3 = [rot[0], rot[1], rot[2], rot[4], rot[5], rot[6], rot[8], rot[9], rot[10]];

    // moving packets and station markers
    const dyn = [];
    for (let i = packets.length - 1; i >= 0; i--) {
      const p = packets[i]; p.t += dt;
      const e = Math.min(1, p.t / p.dur), eased = e * e * (3 - 2 * e);
      for (let n = 0; n < 16; n++) {
        const q = Math.max(0, eased - n * 0.035);
        const dot = Math.min(1, Math.max(-1, p.from[0] * p.to[0] + p.from[1] * p.to[1] + p.from[2] * p.to[2]));
        const om = Math.acos(dot), so = Math.sin(om) || 1;
        const w1 = Math.sin((1 - q) * om) / so, w2 = Math.sin(q * om) / so;
        const pos = norm([w1 * p.from[0] + w2 * p.to[0], w1 * p.from[1] + w2 * p.to[1], w1 * p.from[2] + w2 * p.to[2]]);
        const r = 1.02 + 0.10 * Math.sin(Math.PI * q);
        dyn.push(pos[0] * r, pos[1] * r, pos[2] * r, 10 * (1 - n / 17) + 2, (1 - n / 16) * 0.95);
      }
      if (e >= 1) { flash[p.id] = 1; packets.splice(i, 1); }
    }
    STATIONS.forEach(s => {
      const g = glow[s.id], fl = flash[s.id], p = fromLatLon(s.lat, s.lon);
      const beat = Math.sin(S.t * (s.id === 'approval' ? 2 : 6)) * g;
      dyn.push(p[0] * 1.01, p[1] * 1.01, p[2] * 1.01, 22 + g * 38 + fl * 30 + beat * 4, 0.10 + g * 0.35);   // halo
      dyn.push(p[0] * 1.01, p[1] * 1.01, p[2] * 1.01, 7 + g * 9 + fl * 10 + beat * 2, 0.55 + g * 0.45);     // core
    });

    // draw
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const setCommon = P => {
      gl.useProgram(P.p);
      gl.uniformMatrix4fv(P.u.u_mvp, false, mvp); gl.uniformMatrix3fv(P.u.u_rot, false, rot3);
      gl.uniform3fv(P.u.u_station, S.station); gl.uniform1f(P.u.u_phase, S.wavePhase);
      gl.uniform2f(P.u.u_wave, S.width, S.amp); gl.uniform1f(P.u.u_scan, S.scan); gl.uniform1f(P.u.u_scanAmp, S.scanAmp);
      gl.uniform1f(P.u.u_base, S.base); gl.uniform3fv(P.u.u_color, S.c);
    };

    setCommon(lineProg);
    let loc = gl.getAttribLocation(lineProg.p, 'a_pos');
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuf); gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 12, 0);
    gl.drawArrays(gl.LINES, 0, lineCount);
    gl.disableVertexAttribArray(loc);

    setCommon(pointProg);
    gl.uniform1f(pointProg.u.u_dpr, dpr); gl.uniform1f(pointProg.u.u_focal, dist); gl.uniform1f(pointProg.u.u_maxPt, maxPt);
    const aPos = gl.getAttribLocation(pointProg.p, 'a_pos'), aSa = gl.getAttribLocation(pointProg.p, 'a_sa');
    const drawDots = (buf, count) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(aPos); gl.enableVertexAttribArray(aSa);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 20, 0); gl.vertexAttribPointer(aSa, 2, gl.FLOAT, false, 20, 12);
      gl.drawArrays(gl.POINTS, 0, count);
    };
    gl.uniform1f(pointProg.u.u_useWave, 1); drawDots(dotBuf, QUALITY[quality].dust ? dotCount : dustStart);
    gl.uniform1f(pointProg.u.u_useWave, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(dyn), gl.DYNAMIC_DRAW);
    drawDots(dynBuf, dyn.length / 5);
    gl.disableVertexAttribArray(aPos); gl.disableVertexAttribArray(aSa);

    // labels follow their stations around the globe
    STATIONS.forEach(s => {
      const l = labels[s.id]; if (!l) return;
      const p = fromLatLon(s.lat, s.lon);
      const cx = mvp[0] * p[0] + mvp[4] * p[1] + mvp[8] * p[2] + mvp[12];
      const cy = mvp[1] * p[0] + mvp[5] * p[1] + mvp[9] * p[2] + mvp[13];
      const cw = mvp[3] * p[0] + mvp[7] * p[1] + mvp[11] * p[2] + mvp[15];
      const z = rot[2] * p[0] + rot[6] * p[1] + rot[10] * p[2];   // > 0 faces the viewer
      const x0 = (cx / cw * 0.5 + 0.5) * W, y = (1 - (cy / cw * 0.5 + 0.5)) * H;
      const isActive = s.id === phase;
      const half = (l.el.offsetWidth || 0) / 2 + 12, x = Math.max(half, Math.min(W - half, x0));   // keep the label on screen
      l.el.style.transform = `translate(${x.toFixed(1)}px, ${(y + 20 + glow[s.id] * 14).toFixed(1)}px) translateX(-50%)`;
      l.el.style.opacity = String(Math.max(0, Math.min(1, (z + 0.05) * 2.5)) * (isActive ? 1 : 0.6));
      l.el.style.color = isActive ? `rgb(${S.c.map(v => Math.round(Math.min(1, v + 0.25) * 255)).join(',')})` : '';
      l.el.classList.toggle('on', isActive);
      const text = isActive ? `${s.name} · ${s.work}` : s.name;
      if (text !== l.text) { l.el.textContent = text; l.text = text; }
    });
  }

  /* ------------------------------------------------------------------- control */
  function start() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  function stop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }
  function setQuality(q) {
    enabled = q === 'full' || q === 'light';
    if (enabled) quality = q;
    canvas.hidden = !enabled;
    if (labelBox) labelBox.hidden = !enabled;
    if (enabled) { resize(); start(); } else stop();
  }

  window.addEventListener('resize', () => { if (enabled) resize(); });
  window.addEventListener('pointermove', e => {
    mouse.x = (e.clientX / window.innerWidth) * 2 - 1; mouse.y = (e.clientY / window.innerHeight) * 2 - 1;
  }, {passive: true});
  document.addEventListener('visibilitychange', () => { if (enabled) { document.hidden ? stop() : start(); } });
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); stop(); });
  canvas.addEventListener('webglcontextrestored', () => { if (enabled) location.reload(); });

  api.available = true; api.setPhase = setPhase; api.setQuality = setQuality;
  api.debug = () => ({phase, enabled, quality, yaw: S.yaw, pitch: S.pitch, packets: packets.length, size: [canvas.width, canvas.height]});
  canvas.hidden = true; if (labelBox) labelBox.hidden = true;
})();
