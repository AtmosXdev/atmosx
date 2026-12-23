// Outlook generator: weather systems → smooth threat fields → nested contours.
// Each "system" is one area of severe-weather potential (a trough / front / dryline setup). Its threat is a
// smooth field that peaks in the middle and fades outward, bent slightly by noise so shapes look natural.
// Tornado, wind and hail each get their own field (shifted a little from each other, scaled by how much
// of that hazard the system has). The categorical outlook is derived from those three the way SPC does
// (e.g. 10% tornado or 30% wind/hail → Enhanced), so every outlook is one clean, nested set of areas.
// Everything is clipped to US land.
import { DEG, clamp, fbm, chaikin } from '../util/core.js';
import { GEO } from '../geo/geodata.js';

// grid over the lower 48 (0.2° ≈ 13 mi)
export const G = { x0: -126, y0: 23, s: 0.2, nx: 300, ny: 136 };

// category value c ↔ probability for each hazard (c = 1 Marginal … 5 High)
const TOR_C = [[0, 0], [1, 2], [2, 5], [3, 10], [4, 15], [5, 30], [5.6, 45], [6.2, 60]];
const WIND_C = [[0, 0], [1, 5], [2, 15], [3, 30], [4, 45], [4.8, 60], [5.4, 75], [6, 90]];
const HAIL_C = [[0, 0], [1, 5], [2, 15], [3, 30], [4, 45], [5, 60]];
const probToC = (tab, p) => tab.find(r => r[1] === p)[0];

// ---- US land mask (from county outlines), softened by one cell ----
let MASK = null;
function usMask() {
  if (MASK) return MASK;
  const { nx, ny, x0, y0, s } = G; const m = new Float32Array(nx * ny);
  if (!GEO.countyPolys) { m.fill(1); return m; }  // (only when county shapes aren't loaded)
  for (const c of GEO.countyList) {
    if (!c.rings) continue;
    const i0 = Math.max(0, Math.floor((c.bb[0] - x0) / s)), i1 = Math.min(nx - 1, Math.ceil((c.bb[2] - x0) / s));
    const j0 = Math.max(0, Math.floor((c.bb[1] - y0) / s)), j1 = Math.min(ny - 1, Math.ceil((c.bb[3] - y0) / s));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * nx + i; if (m[k]) continue;
      const lon = x0 + (i + 0.5) * s, lat = y0 + (j + 0.5) * s;
      for (const r of c.rings) if (pip(lon, lat, r)) { m[k] = 1; break; }
    }
  }
  // soften the edge a little so contours follow the coast/border smoothly
  const o = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let a = 0, n = 0; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const ii = i + di, jj = j + dj; if (ii >= 0 && jj >= 0 && ii < nx && jj < ny) { a += m[jj * nx + ii]; n++; } }
    o[j * nx + i] = m[j * nx + i] ? Math.max(0.75, a / n) : a / n * 0.6;
  }
  return (MASK = o);
}
function pip(x, y, r) { let o = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) o = !o; } return o; }

// ---- fields ----
// system: { lon, lat, axis (bearing of long axis, deg), len, wid (semi-axes, miles), peak (category units),
//           tor, wind, hail (0..~1.3 hazard weights), sigTor, sigWind, sigHail (0/1/2), seed, tstm (0..1, size of general-thunder area) }
function sysField(sy, lon, lat, warp, kind) {
  const mpl = 69.05 * Math.cos(lat * DEG);
  // hazard-specific shifts: tornado threat sits in the warm sector (right/south-east side), hail a bit west
  const sh = kind === 'tor' ? [0.05, 0.12] : kind === 'hail' ? [-0.06, -0.18] : kind === 'wind' ? [0.12, 0.05] : [0, 0];
  let dx = (lon - sy.lon) * mpl, dy = (lat - sy.lat) * 69.05;
  const sa = Math.sin(sy.axis * DEG), ca = Math.cos(sy.axis * DEG);
  let u = dx * sa + dy * ca, v = dx * ca - dy * sa;            // u along the axis, v to its right
  u += warp[0] * sy.len * 0.42 - sh[0] * sy.len; v += warp[1] * sy.wid * 0.62 - sh[1] * sy.wid;
  if (v < 0) v *= 1.3;                                          // sharper edge on the cold/dry (left) side
  const len = kind === 'tstm' ? sy.len * 1.4 : sy.len, wid = kind === 'tstm' ? sy.wid * 1.65 : sy.wid;
  const r2 = (u / len) ** 2 + (v / wid) ** 2;
  return Math.exp(-1.15 * r2);
}

// soft maximum: smooth union of overlapping systems
const softmax = (a, b) => a <= 0 ? b : b <= 0 ? a : Math.pow(a ** 6 + b ** 6, 1 / 6);

export function buildFields(systems, seed = 1) {
  const { nx, ny, x0, y0, s } = G; const N = nx * ny; const mask = usMask();
  const F = { cat: new Float32Array(N), tor: new Float32Array(N), wind: new Float32Array(N), hail: new Float32Array(N), tstm: new Float32Array(N) };
  if (!systems.length) return F;
  // bounding area to evaluate
  let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;
  for (const sy of systems) { const r = Math.max(sy.len, sy.wid) * 1.9 / 69 + 2; bx0 = Math.min(bx0, sy.lon - r * 1.3); bx1 = Math.max(bx1, sy.lon + r * 1.3); by0 = Math.min(by0, sy.lat - r); by1 = Math.max(by1, sy.lat + r); }
  const i0 = clamp(Math.floor((bx0 - x0) / s), 0, nx - 1), i1 = clamp(Math.ceil((bx1 - x0) / s), 0, nx - 1);
  const j0 = clamp(Math.floor((by0 - y0) / s), 0, ny - 1), j1 = clamp(Math.ceil((by1 - y0) / s), 0, ny - 1);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = j * nx + i, mk = mask[k]; if (mk <= 0.01) continue;
    const lon = x0 + (i + 0.5) * s, lat = y0 + (j + 0.5) * s;
    let ft = 0, fw = 0, fh = 0, fs = 0;
    for (const sy of systems) {
      const sd = (sy.seed || seed) % 997;
      const warp = [fbm(lon * 0.42 + sd, lat * 0.42, sd, 4) - 0.5, fbm(lon * 0.42, lat * 0.42 - sd, sd + 7, 4) - 0.5];
      const pk = sy.peak;
      if (pk > 0) {
        ft = softmax(ft, pk * sy.tor * sysField(sy, lon, lat, warp, 'tor'));
        fw = softmax(fw, pk * sy.wind * sysField(sy, lon, lat, warp, 'wind'));
        fh = softmax(fh, pk * sy.hail * sysField(sy, lon, lat, warp, 'hail'));
      }
      if (sy.tstm > 0) fs = softmax(fs, (Math.max(pk, 0) + 1.4) * sy.tstm * sysField(sy, lon, lat, warp, 'tstm'));
    }
    F.tor[k] = ft * mk; F.wind[k] = fw * mk; F.hail[k] = fh * mk;
    F.cat[k] = Math.max(F.tor[k], F.wind[k], F.hail[k]);
    F.tstm[k] = Math.max(fs, F.cat[k] * 1.4) * mk;
  }
  return F;
}

// ---- contours (marching squares) ----
export function contour(field, thr, minArea = 0.8) {
  const { nx, ny, x0, y0, s } = G;
  const segs = new Map(); const key = (x, y) => x.toFixed(4) + ',' + y.toFixed(4);
  const val = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny) ? -1 : field[j * nx + i] - thr;
  const P = (i, j) => [x0 + (i + 0.5) * s, y0 + (j + 0.5) * s];
  const lerp = (a, b, va, vb) => { const t = va / (va - vb); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
  const add = (p, q) => { const kp = key(...p); (segs.get(kp) || segs.set(kp, []).get(kp)).push(q); };
  for (let j = -1; j < ny; j++) for (let i = -1; i < nx; i++) {
    const a = val(i, j), b = val(i + 1, j), c = val(i + 1, j + 1), d = val(i, j + 1);
    const idx = (a > 0 ? 1 : 0) | (b > 0 ? 2 : 0) | (c > 0 ? 4 : 0) | (d > 0 ? 8 : 0);
    if (idx === 0 || idx === 15) continue;
    const pa = P(i, j), pb = P(i + 1, j), pc = P(i + 1, j + 1), pd = P(i, j + 1);
    const eB = () => lerp(pa, pb, a, b), eR = () => lerp(pb, pc, b, c), eT = () => lerp(pd, pc, d, c), eL = () => lerp(pa, pd, a, d);
    // segments oriented so the inside (above threshold) is on the left
    const S = {
      1: [[eL, eB]], 2: [[eB, eR]], 3: [[eL, eR]], 4: [[eR, eT]], 6: [[eB, eT]], 7: [[eL, eT]], 8: [[eT, eL]],
      9: [[eT, eB]], 11: [[eT, eR]], 12: [[eR, eL]], 13: [[eR, eB]], 14: [[eB, eL]],
      5: (a + b + c + d) / 4 > 0 ? [[eL, eT], [eR, eB]] : [[eL, eB], [eR, eT]],
      10: (a + b + c + d) / 4 > 0 ? [[eB, eL], [eT, eR]] : [[eB, eR], [eT, eL]],
    }[idx];
    for (const [f, g] of S) { const p = f(), q = g(); add(p, q); }
  }
  // stitch segments into rings
  const rings = [];
  while (segs.size) {
    const [k0, arr] = segs.entries().next().value;
    let cur = arr.pop(); if (!arr.length) segs.delete(k0);
    const start = k0; const ring = [k0.split(',').map(Number)];
    let guard = 0;
    while (guard++ < 100000) {
      const kc = key(...cur); ring.push(cur);
      if (kc === start) break;
      const nxt = segs.get(kc); if (!nxt) break;
      cur = nxt.pop(); if (!nxt.length) segs.delete(kc);
    }
    if (ring.length < 4) continue;
    const area = signedArea(ring);
    if (Math.abs(area) < minArea * s * s * 25) continue;            // drop specks
    // outer ring or hole? look just to the left of the longest edge: inside means the field is above thr there
    let bi = 0, bl = 0; for (let q = 0; q < ring.length - 1; q++) { const l = Math.hypot(ring[q + 1][0] - ring[q][0], ring[q + 1][1] - ring[q][1]); if (l > bl) { bl = l; bi = q; } }
    const [p0, p1] = [ring[bi], ring[bi + 1]], mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    const nxv = -(p1[1] - p0[1]) / (bl || 1) * s * 0.35, nyv = (p1[0] - p0[0]) / (bl || 1) * s * 0.35;
    const leftInside = sample(field, mx + nxv, my + nyv) > thr;
    const outer = (area > 0) === leftInside;
    if (!outer) continue;                                           // holes are dropped
    rings.push(area > 0 ? ring : ring.slice().reverse());
  }
  return rings.map(r => smooth(r));
}
function sample(field, lon, lat) {
  const { nx, ny, x0, y0, s } = G; const fx = (lon - x0) / s - 0.5, fy = (lat - y0) / s - 0.5;
  const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
  const at = (a, b) => (a < 0 || b < 0 || a >= nx || b >= ny) ? 0 : field[b * nx + a];
  return at(i, j) * (1 - tx) * (1 - ty) + at(i + 1, j) * tx * (1 - ty) + at(i, j + 1) * (1 - tx) * ty + at(i + 1, j + 1) * tx * ty;
}
function signedArea(r) { let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a / 2; }
function smooth(r) {
  // thin to roughly one point per grid cell, round corners, then drop points that don't change the shape
  const out = []; for (let i = 0; i < r.length - 1; i += 2) out.push(r[i]);
  return simplify(chaikin(out, 2), 0.02).map(p => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]);
}
// Douglas–Peucker line simplification (tolerance in degrees)
function simplify(pts, tol) {
  if (pts.length < 8) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---- outlook from systems ----
export function outlookFromSystems(systems, seed = 1) {
  const F = buildFields(systems, seed);
  const categorical = [];
  for (let lv = 1; lv <= 5; lv++) for (const ring of contour(F.cat, lv, lv >= 4 ? 0.3 : 0.6)) categorical.push({ level: lv, ring });
  const tstm = contour(F.tstm, 0.75, 1.5).map(ring => ({ ring }));
  const prob = (field, tab, levels) => levels.flatMap(p => contour(field, probToC(tab, p), 0.4).map(ring => ({ p, ring })));
  const tornado = prob(F.tor, TOR_C, [2, 5, 10, 15, 30, 45, 60]);
  const wind = prob(F.wind, WIND_C, [5, 15, 30, 45, 60, 75, 90]);
  const hail = prob(F.hail, HAIL_C, [5, 15, 30, 45, 60]);
  // significant-severe hatching where a system calls for it
  const sig = { tornado: [], wind: [], hail: [] };
  const sigField = (kind, key) => {
    const subset = systems.filter(sy => sy[key] > 0); if (!subset.length) return;
    const Fs = buildFields(subset, seed); const fld = Fs[kind === 'tornado' ? 'tor' : kind];
    const lvl = Math.max(...subset.map(sy => sy[key]));
    for (const ring of contour(fld, kind === 'tornado' ? 2.9 : kind === 'wind' ? 2.9 : 2.5, 0.5)) sig[kind].push({ level: lvl, ring });
  };
  sigField('tornado', 'sigTor'); sigField('wind', 'sigWind'); sigField('hail', 'sigHail');
  const risk = categorical.reduce((m, c) => Math.max(m, c.level), 0);
  return { categorical, tstm, tornado, wind, hail, sig, risk, sigLevel: sig.tornado.reduce((m, c) => Math.max(m, c.level), 0) };
}

// peak value of the categorical field (to size a system so it reaches a wanted risk level)
export function hazardMax(sy) { return Math.max(sy.tor, sy.wind, sy.hail); }
