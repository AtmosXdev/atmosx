// Vector overlays drawn on top of the radar each frame.
import { DEG, offsetMiles, miPerDegLon, cellHash, clamp } from '../util/core.js';
import { mercX, mercY } from './MapView.js';
import { WTYPES, wkey } from '../sim/warnings.js';
import { EF_COLORS, efFromWind, EF_LABEL, dmgEF } from '../sim/tornadoes.js';
import { mesoPos } from '../sim/storms.js';
import { densityAt, binFor } from '../sim/lightning.js';
import { WATCH_TYPES, MD_COLOR } from '../sim/watches.js';
import { GEO } from '../geo/geodata.js';

export function drawWarnings(view, ctx, list, opts = {}) {
  // marine warnings are drawn above severe-thunderstorm ones so the blue outline isn't hidden
  const ord = w => w.type === 'SMW' ? 3.5 : WTYPES[wkey(w)].rank;
  const sorted = list.slice().sort((a, b) => ord(a) - ord(b));
  ctx.save(); ctx.lineJoin = 'round';
  for (const w of sorted) {
    const info = WTYPES[wkey(w)]; const sel = opts.selected === w.id;
    view.pathLonLat(ctx, w.poly, true);
    if (opts.fill) { ctx.fillStyle = info.color + (opts.fillAlpha || '14'); ctx.fill(); }
    const lw = (w.type === 'TOR' ? (w.tag === 'pds' || w.tag === 'emergency' ? 3.4 : 2.6) : w.type === 'SVR' || w.type === 'SMW' ? 2.2 : 1.6) * (opts.thin ? 0.45 : 1);
    if (!opts.thin) { ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = lw + 2; ctx.stroke(); }
    ctx.strokeStyle = info.color; ctx.lineWidth = lw + (sel ? 1.5 : 0);
    if (w.type === 'SPS') ctx.setLineDash([6, 4]);
    ctx.stroke(); ctx.setLineDash([]);
    if (sel) { ctx.fillStyle = info.color + '22'; ctx.fill(); }
  }
  ctx.restore();
}

// Watches: whole counties, lightly filled, with the outer edge drawn. Mesoscale discussions: dashed outline.
const cwCache = new WeakMap();
function ringCW(r) { let v = cwCache.get(r); if (!v) { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += (q[0] - p[0]) * (q[1] + p[1]); } v = a > 0 ? r : r.slice().reverse(); cwCache.set(r, v); } return v; }
export function drawWatches(view, ctx, watches, opts = {}) {
  ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const order = { FFA: 0, SVA: 1, TOA: 2 };
  const bb = view.bounds ? view.bounds() : null;
  for (const w of watches.slice().sort((a, b) => order[a.kind] - order[b.kind])) {
    const col = WATCH_TYPES[w.kind].color;
    ctx.beginPath();
    for (const i of w.counties) {
      const c = GEO.countyList[i]; if (!c?.rings) continue;
      if (bb && (c.bb[2] < bb[0] || c.bb[0] > bb[2] || c.bb[3] < bb[1] || c.bb[1] > bb[3])) continue;
      // every ring drawn the same way round, so overlapping counties (enclaves) merge instead of punching holes
      for (const r of c.rings) { const pts = ringCW(r); pts.forEach(([lon, lat], k) => { const [x, y] = view.project(lon, lat); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); }
    }
    ctx.fillStyle = col + (w.kind === 'FFA' ? '30' : '3a'); ctx.fill();   // solid enough to read as one filled area
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of w.edges) { const [a, b] = view.project(x1, y1), [c, d] = view.project(x2, y2); ctx.moveTo(a, b); ctx.lineTo(c, d); }
    const lw = w.pds ? 3 : 2.2;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = lw + 2; ctx.stroke();
    ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.stroke();
    if (opts.labels && w.counties.length) {
      // label in the middle of the watch
      let sx = 0, sy = 0, n = 0; for (const i of w.counties) { const c = GEO.countyList[i]; sx += c.lon; sy += c.lat; n++; }
      const [x, y] = view.project(sx / n, sy / n);
      const t = w.kind === 'FFA' ? 'FLOOD WATCH' : `${w.pds ? 'PDS ' : ''}${w.kind === 'TOA' ? 'TOR' : 'SVR'} WATCH ${w.num}`;
      pill(ctx, x, y, t, col, w.kind === 'SVA' ? '#111' : '#fff');
    }
  }
  ctx.restore();
}
export function drawMds(view, ctx, mds, opts = {}) {
  ctx.save(); ctx.lineJoin = 'round';
  for (const m of mds) {
    view.pathLonLat(ctx, m.ring, true);
    ctx.fillStyle = MD_COLOR + '12'; ctx.fill();
    ctx.setLineDash([8, 5]); ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = MD_COLOR; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
    if (opts.labels) {
      const top = m.ring.reduce((a, p) => p[1] > a[1] ? p : a);
      const [x, y] = view.project(top[0], top[1]);
      pill(ctx, x, y - 2, `MD ${m.num}`, MD_COLOR, '#111');
    }
  }
  ctx.restore();
}
function pill(ctx, x, y, text, bg, fg) {
  ctx.font = '700 10.5px Inter, system-ui, sans-serif';
  const w = ctx.measureText(text).width + 12, h = 17;
  ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, 4); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 0.5);
}

const EF_MIN = [65, 86, 111, 136, 166, 201];

// A damage swath: nested EF bands along the path, widest where the tornado was widest, with a
// rounded front. Bands are drawn on a separate layer so overlapping pieces don't double up.
let swathCv = null;
function bandFrac(e, wind) { if (wind < EF_MIN[e]) return 0; if (e === 0) return 1; const x = (EF_MIN[e] - 65) / Math.max(1, wind - 65); return 1 - 0.93 * Math.pow(Math.min(1, x), 9); }
// moving average over +-r neighbours (keeps the ends in place)
function smoothArr(a, r) { const n = a.length, o = new Array(n); for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) { s += a[k]; c++; } o[i] = s / c; } return o; }
// how much of the path's width a band covers; ramps in over a few mph so bands taper instead of popping on/off
function bandFracSoft(e, wind) { if (e === 0) return wind >= 60 ? 1 : 0; const ramp = clamp((wind - EF_MIN[e] + 4) / 10, 0, 1); if (!ramp) return 0; return ramp * bandFrac(e, Math.max(wind, EF_MIN[e])); }
function drawSwath(view, ctx, t, pts) {
  if (!swathCv) swathCv = document.createElement('canvas');
  if (swathCv.width !== ctx.canvas.width || swathCv.height !== ctx.canvas.height) { swathCv.width = ctx.canvas.width; swathCv.height = ctx.canvas.height; }
  const g = swathCv.getContext('2d'); const tr = ctx.getTransform(); g.setTransform(tr); g.clearRect(0, 0, view.w, view.h);
  const maxE = Math.max(0, efFromWind(t.maxWind * t.dmgFactor));
  // drop points closer than 1.5 px, then smooth the centreline, the wind and the width along the path
  const P = [], src = [];
  pts.forEach((p, i) => { if (!P.length || i === pts.length - 1 || Math.hypot(p[0] - P.at(-1)[0], p[1] - P.at(-1)[1]) > 1.5) { P.push(p); src.push(t.track[i]); } });
  if (P.length < 2) return;
  const n = P.length, r = Math.min(6, Math.floor(n / 6));
  const xs = smoothArr(P.map(p => p[0]), Math.min(2, r)), ys = smoothArr(P.map(p => p[1]), Math.min(2, r));
  const wind = smoothArr(src.map(q => q[3] * t.dmgFactor), r + 2);
  const halfPx = smoothArr(src.map(q => view.pxPerMile(q[1]) * (q[4] || t.maxWidth) / 1760 / 2), r + 2);
  // unit normal at each point
  const nx = [], ny = [];
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1); let dx = xs[b] - xs[a], dy = ys[b] - ys[a]; const l = Math.hypot(dx, dy) || 1; nx.push(-dy / l); ny.push(dx / l); }
  // band half-widths: each band a little inside the one before so every level stays visible
  const bands = [];
  let prev = halfPx.slice();
  for (let e = 0; e <= maxE; e++) {
    const h = halfPx.map((hp, i) => { const f = bandFracSoft(e, wind[i]); if (!f) return 0; const v = Math.min(hp * f, prev[i] - (e ? 3 : 0)); return v > 0.7 ? v : 0; });
    const hs = smoothArr(h, 2); bands.push(hs); prev = hs.map(v => Math.max(0, v));
  }
  const outline = (h, grow) => {
    // one closed shape per stretch where the band exists, with rounded ends
    let i = 0;
    while (i < n) {
      while (i < n && h[i] <= 0) i++; if (i >= n) break;
      let j = i; while (j + 1 < n && h[j + 1] > 0) j++;
      g.beginPath();
      for (let k = i; k <= j; k++) { const w = h[k] + grow; g.lineTo(xs[k] + nx[k] * w, ys[k] + ny[k] * w); }
      const we = h[j] + grow; g.arc(xs[j], ys[j], we, Math.atan2(ny[j], nx[j]), Math.atan2(-ny[j], -nx[j]), true);
      for (let k = j; k >= i; k--) { const w = h[k] + grow; g.lineTo(xs[k] - nx[k] * w, ys[k] - ny[k] * w); }
      const ws = h[i] + grow; g.arc(xs[i], ys[i], ws, Math.atan2(-ny[i], -nx[i]), Math.atan2(ny[i], nx[i]), true);
      g.closePath(); g.fill();
      i = j + 1;
    }
  };
  for (let e = 0; e <= maxE; e++) {
    g.fillStyle = 'rgba(15,15,20,0.9)'; outline(bands[e], 1.1);
    g.fillStyle = EF_COLORS[e]; outline(bands[e], 0);
  }
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 0.82; ctx.drawImage(swathCv, 0, 0); ctx.restore();
  // the path itself
  ctx.save(); ctx.strokeStyle = 'rgba(70,70,90,0.95)'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); for (let i = 0; i < n; i++) i ? ctx.lineTo(xs[i], ys[i]) : ctx.moveTo(xs[i], ys[i]); ctx.stroke(); ctx.restore();
}
export function drawTornadoTracks(view, ctx, tornadoes, opts = {}) {
  const ppm = view.pxPerMile(view.center()[1]);
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const t of tornadoes) {
    if (t.track.length < 2) continue;
    const pts = t.track.map(p => view.project(p[0], p[1]));
    const [x0, y0] = pts[0];
    let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;
    for (const [x, y] of pts) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
    const m = view.pxPerMile(t.track[0][1]) * t.maxWidth / 1760 + 20;
    if (bx1 < -m || by1 < -m || bx0 > view.w + m || by0 > view.h + m) continue;
    const swath = opts.swath && ppm * (t.maxWidth / 1760) > 3;
    if (swath) { drawSwath(view, ctx, t, pts); continue; }
    const color = opts.byEF ? EF_COLORS[Math.max(0, dmgEF(t))] : t.active ? '#ffffff' : 'rgba(235,235,235,0.75)';
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p));
    if (!opts.byEF) { ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = t.active ? 5 : 4; ctx.stroke(); }
    ctx.strokeStyle = opts.byEF && dmgEF(t) < 0 ? '#a0a6ad' : color; ctx.lineWidth = opts.byEF ? (opts.lw || 2.2) : t.active ? 2.4 : 1.6; ctx.stroke();
    if (opts.markers && view.zoom > 7) {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, y0 - 5); ctx.lineTo(x0 + 4.5, y0 + 3); ctx.lineTo(x0 - 4.5, y0 + 3); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (!t.active) { ctx.font = '600 10px Inter, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = '#000'; const lab = EF_LABEL(dmgEF(t)); ctx.strokeText(lab, x0, y0 + 14); ctx.fillText(lab, x0, y0 + 14); }
    }
  }
  ctx.restore();
}

export function drawTornadoMarkers(view, ctx, sim, focusId) {
  ctx.save();
  for (const t of sim.tornadoes) {
    if (!t.active) continue;
    const [x, y] = view.project(t.lon, t.lat);
    const ef = efFromWind(t.wind);
    if (view.zoom > 10.3) {
      const ppm = view.pxPerMile(t.lat), r = Math.max(14, ppm * t.width / 1760 * 0.55);
      // pressure-wave rings around violent tornadoes
      if (ef >= 4) { const now = performance.now() / 1000; for (let k = 0; k < 3; k++) { const ph = (now * 0.35 + k / 3) % 1; ctx.strokeStyle = `rgba(215,190,255,${0.45 * (1 - ph)})`; ctx.lineWidth = Math.max(4, ppm * 0.08); ctx.beginPath(); ctx.arc(x, y, r * 1.2 + ph * ppm * 2.4, 0, 7); ctx.stroke(); } }
      const gr = ctx.createRadialGradient(x, y, 0, x, y, r * 1.6); gr.addColorStop(0, 'rgba(140,255,240,0.95)'); gr.addColorStop(0.25, 'rgba(110,240,230,0.75)'); gr.addColorStop(0.6, 'rgba(90,200,230,0.25)'); gr.addColorStop(1, 'rgba(90,200,230,0)');
      ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(x, y, r * 1.6, 0, 7); ctx.fill();
      continue;
    }
    if (view.zoom > 9.5 && t.id === focusId) {
      const ppm = view.pxPerMile(t.lat);
      for (const r of [1.2, 2.2]) { ctx.strokeStyle = 'rgba(255,200,200,0.35)'; ctx.lineWidth = Math.max(3, ppm * 0.12); ctx.beginPath(); ctx.arc(x, y, r * ppm, 0, 7); ctx.stroke(); }
    }
    ctx.fillStyle = EF_COLORS[Math.max(0, ef)]; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x, y + 7); ctx.lineTo(x + 6.5, y - 5); ctx.lineTo(x - 6.5, y - 5); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

export function drawStorms(view, ctx, sim, opts = {}) {
  ctx.save(); ctx.font = '600 11px Inter, sans-serif'; ctx.textBaseline = 'middle';
  for (const s of sim.storms) {
    const sel0 = s.id === opts.selected;
    if (!sel0 && (s.type === 'stratiform' || s.intensity < 0.3 || (s.type === 'pulse' && s.intensity < 0.55) || (s.type === 'line' && s.meso < 0.45 && !s.warnedTor))) continue;
    const [x, y] = view.project(s.lon, s.lat);
    if (x < -100 || y < -100 || x > view.w + 100 || y > view.h + 100) continue;
    const sel = s.id === opts.selected;
    if (opts.tracks) {
      // history
      if (s.history.length > 1) { ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.2; ctx.setLineDash([2, 3]); ctx.beginPath(); s.history.forEach((h, i) => { const p = view.project(h[1], h[2]); i ? ctx.lineTo(...p) : ctx.moveTo(...p); }); ctx.lineTo(x, y); ctx.stroke(); ctx.setLineDash([]); }
      // forecast positions at 15/30/45/60 min
      ctx.strokeStyle = sel ? '#fff' : 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(x, y);
      const fps = [15, 30, 45, 60].map(m => { const mi = s.spd * m / 60; return view.project(...offsetMiles(s.lon, s.lat, mi * Math.sin(s.dir * DEG), mi * Math.cos(s.dir * DEG))); });
      fps.forEach(p => ctx.lineTo(...p)); ctx.stroke();
      ctx.fillStyle = '#fff'; fps.forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], 2.2, 0, 7); ctx.fill(); });
    }
    // centroid
    ctx.lineWidth = sel ? 2.5 : 1.5; ctx.strokeStyle = sel ? '#fff' : 'rgba(255,255,255,0.85)'; ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.arc(x, y, sel ? 7 : 5, 0, 7); ctx.fill(); ctx.stroke();
    // rotation
    if (s.meso > 0.45) {
      const [mx, my] = view.project(...mesoPos(sim, s));
      const r = Math.max(7, view.pxPerMile(s.lat) * (1 + s.R * 0.12));
      ctx.strokeStyle = s.tornadoId ? '#ff3b3b' : s.meso > 0.62 ? '#ffd21a' : 'rgba(255,210,26,0.6)'; ctx.lineWidth = s.meso > 0.62 ? 2.5 : 1.5;
      ctx.beginPath(); ctx.arc(mx, my, r, 0, 7); ctx.stroke();
      ctx.beginPath(); ctx.arc(mx, my, r, -0.6, 0.6); ctx.lineWidth = 4; ctx.stroke(); // swirl cue
    }
    if (opts.labels && view.zoom > 5.5) {
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.fillStyle = '#cfe3ff';
      ctx.strokeText(s.id, x + 9, y - 9); ctx.fillText(s.id, x + 9, y - 9);
    }
  }
  ctx.restore();
}

function bolt(ctx, x, y, s, color) {
  ctx.beginPath(); ctx.moveTo(x + 2 * s, y - 7 * s); ctx.lineTo(x - 3.2 * s, y + 0.8 * s); ctx.lineTo(x - 0.2 * s, y + 0.8 * s); ctx.lineTo(x - 2 * s, y + 7 * s); ctx.lineTo(x + 3.4 * s, y - 1.2 * s); ctx.lineTo(x + 0.4 * s, y - 1.2 * s); ctx.closePath();
  ctx.fillStyle = color; ctx.fill(); ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineWidth = 0.9; ctx.stroke();
}
export { bolt };

// Each cloud-to-ground strike shows as a brief yellow flash where it hit.
// The flash lasts about one real second whatever the simulation speed.
export function drawLightning(view, ctx, sim, opts = {}) {
  const speed = Math.max(1, opts.speed || 1), life = speed * 1.0; // sim seconds a flash stays visible
  const now = sim.t, r0 = view.zoom < 5 ? 5 : view.zoom < 8 ? 8 : 11;
  ctx.save(); ctx.globalCompositeOperation = 'lighter';
  for (let i = sim.strikes.length - 1; i >= 0; i--) {
    const s = sim.strikes[i]; if (s.t > now) continue;
    const age = now - s.t; if (age > life) break; // strikes are stored oldest first
    const [x, y] = view.project(s.lon, s.lat); if (x < -20 || y < -20 || x > view.w + 20 || y > view.h + 20) continue;
    const a = 1 - age / life, r = r0 * (0.7 + 0.5 * a);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,255,220,${a})`); g.addColorStop(0.35, `rgba(255,225,40,${0.85 * a})`); g.addColorStop(1, 'rgba(255,200,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  }
  ctx.restore();
}

export function drawChasers(view, ctx, sim) {
  if (view.zoom < 7.4) return;
  ctx.save(); ctx.textBaseline = 'middle'; const labeled = [];
  for (const c of sim.chasers) {
    const [x, y] = view.project(c.lon, c.lat); if (x < -60 || y < -30 || x > view.w + 60 || y > view.h + 30) continue;
    ctx.fillStyle = c.color; ctx.globalAlpha = 0.55;
    for (const p of c.trail) { const [tx, ty] = view.project(p[0], p[1]); ctx.beginPath(); ctx.arc(tx, ty, 2, 0, 7); ctx.fill(); }
    ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(x, y, 3.4, 0, 7); ctx.fill(); ctx.stroke();
    if (view.zoom > 8.3 && !labeled.some(([a, b]) => Math.abs(a - x) < 90 && Math.abs(b - y) < 26)) {
      labeled.push([x, y]);
      ctx.font = '700 12px Inter, sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.strokeText(c.name, x + 7, y - 1); ctx.fillStyle = c.color; ctx.fillText(c.name, x + 7, y - 1);
      ctx.font = '500 9.5px Inter, sans-serif'; ctx.strokeText(c.status, x + 8, y + 11); ctx.fillStyle = '#fff'; ctx.fillText(c.status, x + 8, y + 11);
    }
  }
  ctx.restore();
}

export function drawDraft(view, ctx, pts, color = '#fff', closed = false) {
  if (!pts.length) return;
  ctx.save(); view.pathLonLat(ctx, pts, closed); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = color; for (const p of pts) { const [x, y] = view.project(...p); ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill(); }
  ctx.restore();
}
