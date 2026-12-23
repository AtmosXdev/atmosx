// Real buildings and roads near tornado paths (from OpenStreetMap), colored by the simulated damage.
// Loaded only when you zoom in close to a tornado path, a small area at a time, and only where the
// map can reach the internet. The damage itself is simulated: it comes from the game's tornadoes.
import { distMi } from '../util/core.js';
import { efFromWind } from '../sim/tornadoes.js';

export const OSM_CREDIT = 'Buildings and roads © OpenStreetMap contributors';
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const CELL = 0.03;                     // degrees (~2 miles)
const cells = new Map();               // key -> { state, b: [...buildings], r: [...roads] }
let inflight = 0, failures = 0, epIdx = 0;
export const structStatus = { state: 'idle', loaded: 0, failed: 0 };   // idle | loading | ok | offline

const key = (i, j) => i + ':' + j;
const cellOf = (lon, lat) => [Math.floor(lon / CELL), Math.floor(lat / CELL)];

function fetchCell(i, j) {
  const k = key(i, j); if (cells.has(k)) return; if (inflight >= 2) return;
  const s = (j * CELL).toFixed(4), w = (i * CELL).toFixed(4), n = ((j + 1) * CELL).toFixed(4), e = ((i + 1) * CELL).toFixed(4);
  const q = `[out:json][timeout:40];(way["building"](${s},${w},${n},${e});way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|motorway_link|trunk_link|primary_link)$"](${s},${w},${n},${e}););out geom;`;
  const c = { state: 'loading', b: [], r: [], x0: i * CELL, y0: j * CELL, x1: (i + 1) * CELL, y1: (j + 1) * CELL }; cells.set(k, c); inflight++; structStatus.state = 'loading';
  const ep = ENDPOINTS[epIdx % ENDPOINTS.length];
  fetch(ep, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(js => {
      for (const el of js.elements || []) {
        if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
        const pts = el.geometry.map(g => [g.lon, g.lat]);
        if (el.tags?.building) {
          let cx = 0, cy = 0; for (const p of pts) { cx += p[0]; cy += p[1]; } cx /= pts.length; cy /= pts.length;
          c.b.push({ pts, cx, cy, ef: -2, big: pts.length > 12 || area(pts) > 4e-8 });
        } else if (el.tags?.highway) c.r.push({ pts, dense: densify(pts), name: el.tags.name || el.tags.ref || '', major: /motorway|trunk|primary/.test(el.tags.highway), crossed: false, at: null });
      }
      c.state = 'ok'; structStatus.loaded++; structStatus.state = 'ok'; failures = 0;
      c.done = new Map();              // tornado id -> track points already checked
    })
    .catch(() => { c.state = 'failed'; structStatus.failed++; failures++; epIdx++; if (failures >= 3 && !structStatus.loaded) structStatus.state = 'offline'; setTimeout(() => { if (cells.get(k) === c) cells.delete(k); }, 60000); })
    .finally(() => { inflight--; });
}
// extra points along long straight roads so crossings are found
function densify(pts) { const out = [pts[0]]; for (let i = 1; i < pts.length; i++) { const [ax, ay] = pts[i - 1], [bx, by] = pts[i]; const n = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.0015); for (let k = 1; k <= n; k++) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n]); } return out; }
function area(p) { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(a / 2); }

// distance (miles) from a point to a segment, and how far along it is (0..1)
function segDist(px, py, ax, ay, bx, by) {
  const k = Math.cos(py * Math.PI / 180) * 69.17, ky = 69.05;
  const x = (px - ax) * k, y = (py - ay) * ky, dx = (bx - ax) * k, dy = (by - ay) * ky;
  const L = dx * dx + dy * dy; let t = L ? (x * dx + y * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return [Math.hypot(x - t * dx, y - t * dy), t];
}
// wind felt at a distance from the center line: full strength in the core, weaker toward the edge
function windAt(seg, d, dmg) {
  const half = (seg.w / 1760) / 2; if (d > half) return 0;
  const r = d / half; const f = r < 0.3 ? 1 : 1 - 0.48 * ((r - 0.3) / 0.7);
  return seg.wind * f * dmg;
}

// run new parts of every tornado path over the loaded buildings and roads
function applyDamage(tornadoes) {
  for (const c of cells.values()) {
    if (c.state !== 'ok') continue;
    for (const t of tornadoes) {
      if (t.track.length < 2) continue;
      let from = c.done.get(t.id) || 0; if (from >= t.track.length - 1) continue;
      for (let i = Math.max(1, from); i < t.track.length; i++) {
        const a = t.track[i - 1], b = t.track[i]; const seg = { wind: b[3], w: Math.max(30, b[4] || t.maxWidth) };
        const half = seg.w / 1760 / 2, near = half + 0.6, pad = near / 50 + 0.002;
        const x0 = Math.min(a[0], b[0]) - pad * 1.3, x1 = Math.max(a[0], b[0]) + pad * 1.3, y0 = Math.min(a[1], b[1]) - pad, y1 = Math.max(a[1], b[1]) + pad;
        if (x1 < c.x0 || x0 > c.x1 || y1 < c.y0 || y0 > c.y1) continue;      // this piece of path doesn't reach the cell
        for (const bd of c.b) {
          if (bd.cx < x0 || bd.cx > x1 || bd.cy < y0 || bd.cy > y1) continue;
          const [d] = segDist(bd.cx, bd.cy, a[0], a[1], b[0], b[1]); if (d > near) continue;
          bd.near = true;                                   // close enough to show (undamaged ones in blue)
          const ef = efFromWind(windAt(seg, d, t.dmgFactor)); if (ef > bd.ef) bd.ef = ef;
        }
        for (const rd of c.r) {
          rd.mask ||= new Uint8Array(rd.dense.length);
          for (let q = 0; q < rd.dense.length; q++) {
            const p = rd.dense[q]; if (p[0] < x0 || p[0] > x1 || p[1] < y0 || p[1] > y1) continue;
            const [d] = segDist(p[0], p[1], a[0], a[1], b[0], b[1]); if (d > near) continue;
            rd.near = true; rd.mask[q] = d < half ? 2 : 1;
            if (d < half * 0.5 && !rd.crossed) { rd.crossed = true; rd.at = p; rd.by = t.id; }
          }
        }
      }
      c.done.set(t.id, t.track.length - 1);
    }
  }
}

// ask for the cells around tornado paths that are in view
export function requestStructures(view, tornadoes) {
  if (view.zoom < 12.3 || !tornadoes.length) return;
  const [lw, ls] = view.unproject(0, view.h), [le, ln] = view.unproject(view.w, 0);
  const want = new Set();
  for (const t of tornadoes) for (let i = 0; i < t.track.length; i += 2) {
    const p = t.track[i]; if (p[0] < lw - 0.03 || p[0] > le + 0.03 || p[1] < ls - 0.03 || p[1] > ln + 0.03) continue;
    const r = ((p[4] || t.maxWidth) / 1760 / 2 + 0.6) / 55;           // degrees around the path worth loading
    const [a0, b0] = cellOf(p[0] - r * 1.3, p[1] - r), [a1, b1] = cellOf(p[0] + r * 1.3, p[1] + r);
    for (let ci = a0; ci <= a1; ci++) for (let cj = b0; cj <= b1; cj++) want.add(key(ci, cj));
  }
  const last = tornadoes.filter(t => t.active).map(t => t.track.at(-1));
  for (const p of last) { const [ci, cj] = cellOf(p[0], p[1]); want.add(key(ci, cj)); want.add(key(ci + 1, cj)); want.add(key(ci, cj + 1)); }
  // nearest first
  const [cx, cy] = view.center();
  [...want].filter(k => !cells.has(k)).map(k => k.split(':').map(Number)).sort((a, b) => distMi(cx, cy, (a[0] + 0.5) * CELL, (a[1] + 0.5) * CELL) - distMi(cx, cy, (b[0] + 0.5) * CELL, (b[1] + 0.5) * CELL)).slice(0, 2).forEach(([i, j]) => fetchCell(i, j));
}

const COL = { intact: 'rgba(94,200,255,0.85)', 0: '#ffe14d', 1: '#ffe14d', 2: '#ff9a1f', 3: '#ff4a2a', 4: '#ff2a2a', 5: '#ff2a2a' };
let lastSim = null, lastT = 0;
export function drawStructures(view, ctx, sim) {
  if (sim !== lastSim || sim.t < lastT) { clearStructureDamage(); lastSim = sim; }   // a new or restarted day
  lastT = sim.t;
  const tornadoes = sim.tornadoes;
  if (view.zoom < 12.3) return false;
  applyDamage(tornadoes);
  const [lw, ls] = view.unproject(0, view.h), [le, ln] = view.unproject(view.w, 0);
  const alpha = Math.min(1, (view.zoom - 12.3) / 0.7);
  let any = false;
  ctx.save(); ctx.globalAlpha = alpha; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const visible = [...cells.values()].filter(c => c.state === 'ok');
  // roads near the path (cyan), thicker where the tornado crossed
  ctx.strokeStyle = 'rgba(41,211,224,0.75)';
  for (const c of visible) for (const rd of c.r) {
    if (!rd.near || rd.pts.every(p => p[0] < lw || p[0] > le) || rd.pts.every(p => p[1] < ls || p[1] > ln)) continue;
    // only the stretches near the path; brighter and thicker inside the damage
    for (const lvl of [1, 2]) {
      ctx.lineWidth = lvl === 2 ? (rd.major ? 4 : 3) : rd.major ? 2.4 : 1.4; ctx.strokeStyle = lvl === 2 ? '#29d3e0' : 'rgba(41,211,224,0.55)';
      ctx.beginPath(); let on = false;
      for (let q = 0; q < rd.dense.length; q++) { const m = rd.mask?.[q] || 0; if (m >= lvl) { const [x, y] = view.project(rd.dense[q][0], rd.dense[q][1]); on ? ctx.lineTo(x, y) : ctx.moveTo(x, y); on = true; } else on = false; }
      ctx.stroke();
    }
    any = true;
  }
  // buildings, batched by color
  const groups = new Map();
  for (const c of visible) for (const b of c.b) {
    if (!b.near || b.cx < lw || b.cx > le || b.cy < ls || b.cy > ln) continue;
    const k = b.ef >= 0 ? b.ef : 'intact'; let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(b);
  }
  // one small path per building: far faster than one giant path with thousands of pieces
  for (const [k, list] of groups) {
    ctx.fillStyle = COL[k]; const outline = k !== 'intact' && k >= 3; if (outline) { ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 0.9; }
    for (const b of list) {
      ctx.beginPath(); b.pts.forEach((p, i) => { const [x, y] = view.project(p[0], p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.fill();
      if (outline) ctx.stroke();
    }
    any = true;
  }
  // "Road crossed" labels (a few, spread out)
  if (view.zoom > 13.2) {
    ctx.font = '600 12px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const placed = [];
    for (const c of visible) for (const rd of c.r) {
      if (!rd.crossed || !rd.at) continue; const [x, y] = view.project(rd.at[0], rd.at[1]);
      if (x < 0 || y < 0 || x > view.w || y > view.h || placed.some(([a, b]) => Math.hypot(a - x, b - y) < 140)) continue;
      placed.push([x, y]); const txt = rd.name ? `${rd.name} crossed` : 'Road crossed';
      const w = ctx.measureText(txt).width + 10; ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(x - w / 2, y - 16, w, 17); ctx.fillStyle = '#5ff0ff'; ctx.fillText(txt, x, y - 7.5);
    }
  }
  ctx.restore();
  return any;
}
// totals for the damage card
export function structureCounts(tid) {
  let hit = 0, destroyed = 0, roads = 0;
  for (const c of cells.values()) { if (c.state !== 'ok') continue; for (const b of c.b) if (b.ef >= 0) { hit++; if (b.ef >= 4) destroyed++; } for (const r of c.r) if (r.crossed && (!tid || r.by === tid)) roads++; }
  return { hit, destroyed, roads };
}
export function clearStructureDamage() { for (const c of cells.values()) { if (c.state !== 'ok') continue; c.done = new Map(); for (const b of c.b) { b.ef = -2; b.near = false; } for (const r of c.r) { r.crossed = false; r.at = null; r.near = false; r.mask = null; } } }
