// Radar display. Each radar's bins (360 radials × 334 gates of ~1 km, out to 200 mi) are worked out in
// a background worker once per scan, then drawn by the graphics card: every screen pixel finds its
// nearest radar and the bin it falls in. So panning and zooming cost almost nothing, the bins look the
// same at every zoom, and they never move or change until the next scan.
import { miPerDegLon } from '../util/core.js';
import { computeRadar, radarHasWeather, siteSize, NAZ, NRP, DR } from './field.js';

const MAXSLOTS = 48;
const app_playing = () => typeof window !== 'undefined' && !!window.TornadicEarth?.playing;   // radars held at once (fewer if the graphics card's textures are small)

const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D atlas; uniform highp sampler2D radars; uniform int n, sx, naz, nrp; uniform float maxr, dr;
uniform vec2 size; uniform float dpr, W, cy, lonC;
out vec4 o;
const float TAU = 6.283185307179586;
void main() {
  vec2 px = vec2(gl_FragCoord.x, size.y * dpr - gl_FragCoord.y) / dpr;
  float lon = lonC + (px.x - size.x * 0.5) / W * 360.0;
  float my = cy + (px.y - size.y * 0.5) / W;
  float lat = 114.59155902616465 * atan(exp((0.5 - my) * TAU)) - 90.0;
  float best = 1e20; vec4 R = vec4(0.0); int found = 0;
  for (int i = 0; i < ${MAXSLOTS}; i++) {
    if (i >= n) break;
    vec4 r = texelFetch(radars, ivec2(i, 0), 0);
    float ex = (lon - r.x) * r.w, ey = (lat - r.y) * 69.05; float d = ex * ex + ey * ey;
    if (d < best) { best = d; R = r; found = 1; }
  }
  if (found == 0) discard;
  float rng = sqrt(best); if (rng >= maxr) discard;
  float az = atan((lon - R.x) * R.w, (lat - R.y) * 69.05); if (az < 0.0) az += TAU;
  int ia = min(int(az / TAU * float(naz)), naz - 1); int ir = int(rng / dr);
  int slot = int(R.z + 0.5);
  vec4 c = texelFetch(atlas, ivec2((slot % sx) * naz + ia, (slot / sx) * nrp + ir), 0);
  if (c.a == 0.0) discard;
  o = vec4(c.rgb * c.a, c.a);
}`;

export class RadarRenderer {
  constructor() {
    this.res = new Map();        // radar id -> { key, site, q, rgba(cpu fallback), slot }
    this.pending = new Set(); this.key = ''; this.mode = 'REF'; this.version = 0; this.drawn = '';
    this.wantIds = []; this.incoming = new Map(); this.shownKey = ''; this.shownT = null; this.slots = MAXSLOTS;
    this._initGL(); this._initWorker();
  }
  _initGL() {
    try {
      const cv = document.createElement('canvas'), gl = cv.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
      if (!gl) return;
      const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
      gl.useProgram(pr);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const tex = (unit) => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST); for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE); return t; };
      this.maxTex = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE));
      this.atlas = tex(0);
      this.radTex = tex(1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MAXSLOTS, 1, 0, gl.RGBA, gl.FLOAT, null);
      gl.uniform1i(gl.getUniformLocation(pr, 'atlas'), 0); gl.uniform1i(gl.getUniformLocation(pr, 'radars'), 1);
      this.u = Object.fromEntries(['n', 'sx', 'naz', 'nrp', 'maxr', 'dr', 'size', 'dpr', 'W', 'cy', 'lonC'].map(k => [k, gl.getUniformLocation(pr, k)]));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      this.gl = gl; this.glCanvas = cv; this._configure({ naz: NAZ, nrp: NRP, maxr: 200 });
    } catch (e) { console.warn('Radar: WebGL2 not available, drawing on the CPU instead', e); this.gl = null; }
  }
  // the radar picture size (radials × gates) decides how many radars fit on the graphics card at once
  _configure(sz) {
    if (this.cfg && this.cfg.naz === sz.naz && this.cfg.nrp === sz.nrp && this.cfg.maxr === sz.maxr) return;
    this.cfg = { naz: sz.naz, nrp: sz.nrp, maxr: sz.maxr }; this.res.clear(); this.incoming.clear(); this.pending.clear(); this.version++;
    if (!this.gl) { this.slots = MAXSLOTS; return; }
    const gl = this.gl, mx = this.maxTex; this.sx = Math.max(1, Math.floor(mx / sz.naz)); const sy = Math.max(1, Math.min(Math.floor(mx / sz.nrp), Math.ceil(MAXSLOTS / this.sx)));
    this.slots = Math.min(MAXSLOTS, this.sx * sy);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.sx * sz.naz, sy * sz.nrp, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  _initWorker() {
    try {
      const src = typeof window !== 'undefined' && window.TE_RADAR_WORKER;
      this.worker = src ? new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
        : new Worker(new URL('./radarWorker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = e => this._result(e.data);
      this.worker.onerror = e => { console.warn('Radar worker failed, working on the main thread', e.message); this.worker = null; this.sentKey = null; };
    } catch (e) { this.worker = null; }
  }
  _result(m) {
    this.pending.delete(m.key + '|' + m.id);
    if (m.key !== this.key) return;                          // an older scan or radar mode
    if (this.siteById?.get(m.id)) this.incoming.set(m.id, m);
    this._tryCommit();
  }
  // every radar on screen switches to the new scan at the same moment
  _tryCommit() {
    if (!this.incoming.size) return;
    const ready = id => this.incoming.has(id) || this.res.get(id)?.key === this.key;
    if (this.shownKey === this.key || this.wantIds.every(ready)) {
      for (const m of this.incoming.values()) this._install(m);
      this.incoming.clear(); this.shownKey = this.key; this.shownT = this.keyT; this.version++;
    }
  }
  _install(m) {
    const site = this.siteById.get(m.id);
    const old = this.res.get(m.id);
    const r = { key: m.key, site, q: m.q, rgba: m.rgba, slot: old?.slot ?? this._slot(site), mpl: miPerDegLon(site.lat), size: siteSize(site) };
    this.res.set(m.id, r);
    if (this.gl && r.slot >= 0) {
      const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
      const c = this.cfg; gl.texSubImage2D(gl.TEXTURE_2D, 0, (r.slot % this.sx) * c.naz, Math.floor(r.slot / this.sx) * c.nrp, c.naz, c.nrp, gl.RGBA, gl.UNSIGNED_BYTE, m.rgba);
      r.rgba = null;   // lives on the graphics card now
    }
  }
  _slot(site) {
    const used = new Set([...this.res.values()].map(r => r.slot));
    for (let s = 0; s < this.slots; s++) if (!used.has(s)) return s;
    // full: drop the radar farthest from what we want now
    let worst = null, wd = -1;
    for (const [id, r] of this.res) { if (this.wantIds.includes(id)) continue; const d = Math.hypot(r.site.lon - site.lon, r.site.lat - site.lat); if (d > wd) { wd = d; worst = id; } }
    if (worst == null) return -1;
    const s = this.res.get(worst).slot; this.res.delete(worst); return s;
  }

  // every frame: decide which radars are needed and ask for any that aren't ready for this scan
  update(view, scan, mode, site, sites) {
    if (!this.siteById) this.siteById = new Map(sites.map(s => [s.id, s]));
    if (site) this.siteById.set(site.id, site);
    this._configure(siteSize(site?.naz ? site : {}));
    // switching modes starts a fresh request (#gen), so coming back to a mode in the same scan recomputes it
    if (mode !== this.mode) { this.mode = mode; this.gen = (this.gen || 0) + 1; this.res.clear(); this.pending.clear(); this.incoming.clear(); this.version++; }
    const key = `${scan.sim?.scenario?.seed}|${scan.no}|${scan.version}|${scan.t}#${mode}#${this.gen || 0}`;
    // a newer scan: start on it, unless the one in progress hasn't been shown yet (then finish that first,
    // so at high speeds the radar skips scans instead of never catching up)
    const busy = this.key && this.shownKey !== this.key && this.key.split('#')[1] === mode && performance.now() - this.keyStarted < 8000
      && this.scan?.sim === scan.sim && scan.t >= this.keyT && app_playing();   // restarts, new scenarios, rewinds and edits while paused never wait
    if (key !== this.key && !busy) { this.key = key; this.keyT = scan.t; this.scan = scan; this.keyStarted = performance.now(); this.weather = new Map(); this.sentKey = null; this.incoming.clear(); }
    scan = this.scan || scan; const curKey = this.key;
    // radars whose coverage touches the screen (velocity: only the selected radar)
    const [l, b, r, t] = view.bounds(), padLat = 200 / 69, cLon = (l + r) / 2, cLat = (b + t) / 2;
    let cand;
    if (site?.naz) cand = [site];    // one big radar covers everything
    else if (mode === 'VEL') cand = site ? [site] : [];
    else cand = sites.filter(s => { const pl = 200 / miPerDegLon(s.lat); return s.lon > l - pl && s.lon < r + pl && s.lat > b - padLat && s.lat < t + padLat; });
    if (!site?.naz) cand = cand.filter(s => { if (!this.weather.has(s.id)) this.weather.set(s.id, radarHasWeather(s, scan)); return this.weather.get(s.id); });
    cand.sort((a, c) => Math.hypot(a.lon - cLon, a.lat - cLat) - Math.hypot(c.lon - cLon, c.lat - cLat));
    cand = cand.slice(0, this.slots);
    this.wantIds = cand.map(s => s.id); this.wantSet = new Set(this.wantIds);
    if (!this.shownT) this.shownT = scan.t;
    this._tryCommit();
    const todo = cand.filter(s => this.res.get(s.id)?.key !== curKey && !this.incoming.has(s.id) && !this.pending.has(curKey + '|' + s.id));
    if (todo.length) {
      if (this.worker) {
        const send = { key: curKey, mode, sites: cand.filter(s => this.res.get(s.id)?.key !== curKey && !this.incoming.has(s.id)).map(s => ({ id: s.id, lon: s.lon, lat: s.lat, naz: s.naz, maxr: s.maxr })) };
        if (this.sentKey !== curKey) { send.scan = packScan(scan); this.sentKey = curKey; }
        for (const s of todo) this.pending.add(curKey + '|' + s.id);
        this.worker.postMessage(send);
      } else {
        // no worker: one radar per frame on the main thread
        const s = todo[0], out = computeRadar(s, scan, mode);
        this._result({ key: curKey, id: s.id, rgba: out.rgba, q: out.q });
      }
    }
  }

  // the radars drawn right now: computed, for this mode, and wanted (stale scans stay until replaced)
  _shown() { return [...this.res.values()].filter(r => r.slot >= 0 && this.wantSet?.has(r.site.id)); }

  draw(view, ctx, opacity = 0.92) {
    const shown = this._shown(); if (!shown.length) return;
    const SL = MAXSLOTS;
    if (this.gl) {
      const gl = this.gl, dpr = Math.max(1, ctx.getTransform().a || 1), w = Math.round(view.w * dpr), h = Math.round(view.h * dpr);
      const sig = `${view.cx},${view.cy},${view.zoom},${w},${h},${this.version},${shown.length}`;
      if (sig !== this.drawn) {
        this.drawn = sig;
        if (this.glCanvas.width !== w || this.glCanvas.height !== h) { this.glCanvas.width = w; this.glCanvas.height = h; }
        gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        const data = new Float32Array(SL * 4); shown.forEach((r, i) => data.set([r.site.lon, r.site.lat, r.slot, r.mpl], i * 4));
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.radTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SL, 1, gl.RGBA, gl.FLOAT, data);
        const [lonC] = view.center();
        gl.uniform1i(this.u.n, shown.length); gl.uniform1i(this.u.sx, this.sx); gl.uniform1i(this.u.naz, this.cfg.naz); gl.uniform1i(this.u.nrp, this.cfg.nrp); gl.uniform1f(this.u.maxr, this.cfg.maxr); gl.uniform1f(this.u.dr, DR); gl.uniform2f(this.u.size, view.w, view.h); gl.uniform1f(this.u.dpr, dpr);
        gl.uniform1f(this.u.W, view.W); gl.uniform1f(this.u.cy, view.cy); gl.uniform1f(this.u.lonC, lonC);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      ctx.save(); ctx.globalAlpha = opacity; ctx.imageSmoothingEnabled = false; ctx.drawImage(this.glCanvas, 0, 0, view.w, view.h); ctx.restore();
      return;
    }
    // CPU fallback: paint at 2 px when the view or data changes
    const sig = `${view.cx},${view.cy},${view.zoom},${view.w},${view.h},${this.version}`;
    if (sig !== this.drawn) {
      this.drawn = sig;
      const S = 2, cols = Math.ceil(view.w / S), rows = Math.ceil(view.h / S);
      if (!this.cpu) { this.cpu = document.createElement('canvas'); }
      if (this.cpu.width !== cols || this.cpu.height !== rows) { this.cpu.width = cols; this.cpu.height = rows; this.cpuImg = this.cpu.getContext('2d').createImageData(cols, rows); }
      const px = this.cpuImg.data; px.fill(0);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const [lon, lat] = view.unproject(i * S + 1, j * S + 1); const hit = this._bin(shown, lon, lat); if (!hit) continue;
        const o = hit.k * 4; const src = hit.r.rgba; if (!src || !src[o + 3]) continue;
        const d = (j * cols + i) * 4; px[d] = src[o]; px[d + 1] = src[o + 1]; px[d + 2] = src[o + 2]; px[d + 3] = src[o + 3];
      }
      this.cpu.getContext('2d').putImageData(this.cpuImg, 0, 0);
    }
    ctx.save(); ctx.globalAlpha = opacity; ctx.imageSmoothingEnabled = false; ctx.drawImage(this.cpu, 0, 0, view.w, view.h); ctx.restore();
  }
  _bin(list, lon, lat) {
    let best = null, bd = 1e18;
    for (const r of list) { const d = ((lon - r.site.lon) * r.mpl) ** 2 + ((lat - r.site.lat) * 69.05) ** 2; if (d < bd) { bd = d; best = r; } }
    if (!best) return null; const rng = Math.sqrt(bd), { naz, maxr } = best.size; if (rng >= maxr) return null;
    let a = Math.floor(Math.atan2((lon - best.site.lon) * best.mpl, (lat - best.site.lat) * 69.05) / (2 * Math.PI) * naz); a = ((a % naz) + naz) % naz;
    return { r: best, k: Math.floor(rng / DR) * naz + a };
  }
  // value readout at a lon/lat (for the hover inspector)
  sample(view, lon, lat) {
    const hit = this._bin(this._shown(), lon, lat); if (!hit) return null;
    const q = hit.r.q, k = hit.k * 3; if (k + 2 >= q.length) return null;
    return { dbz: q[k] === -128 ? -99 : q[k], vel: q[k + 1] * 1.2, cc: q[k + 2] === -1 ? -1 : q[k + 2] / 100 };
  }
}

// what the worker needs from the scan (plain data only)
function packScan(scan) {
  return { t: scan.t, version: scan.version, scenario: { motion: scan.scenario.motion, seed: scan.scenario.seed },
    storms: scan.storms, tornadoes: scan.tornadoes, tornadoById: scan.tornadoById };
}
