// Forecast model guidance for Forecaster Career (all simulated).
// The day's real threat areas are drawn once into a small grid, then every product is worked out from
// that grid with simple math: fast enough to scrub through forecast hours smoothly. The "model" is a bit
// off (displaced 50–150 miles and noisy), like real models, so it helps without giving the answer away.
import { mulberry32, hashString, clamp, offsetMiles, DEG } from '../util/core.js';
import { REF, lutIndex } from '../radar/colortables.js';

export const PRODUCTS = {
  radar: { name: 'Simulated radar', short: 'Sim radar', unit: 'dBZ', simple: 'Where the model expects storms at this hour.' },
  cape: { name: 'Instability (CAPE)', short: 'CAPE', unit: 'J/kg', simple: 'Storm energy. More = stronger updrafts.' },
  shear: { name: '0–6 km wind shear', short: 'Shear', unit: 'kt', simple: 'How much the wind changes with height. 40+ kt helps storms organize.' },
  srh: { name: '0–1 km helicity (SRH)', short: 'Helicity', unit: 'm²/s²', simple: 'Spin near the ground. 150+ favors tornadoes.' },
  dew: { name: 'Dewpoint', short: 'Dewpoint', unit: '°F', simple: 'Low-level moisture. 60°F+ is usually needed for severe storms.' },
  lapse: { name: '700–500 mb lapse rate', short: 'Lapse rate', unit: '°C/km', simple: 'How fast air cools with height. 7+ is steep and helps large hail.' },
  lcl: { name: 'Cloud-base height (LCL)', short: 'LCL', unit: 'm', simple: 'How high cloud bases are. Low bases (under 1000 m) favor tornadoes.' },
  scp: { name: 'Supercell composite (SCP)', short: 'SCP', unit: '', simple: 'Combines energy, shear and spin. 4+ supports supercells.' },
  stp: { name: 'Significant tornado parameter (STP)', short: 'STP', unit: '', simple: 'Tornado ingredients together. 1+ is notable; 3+ is a strong signal.' },
};
// which products each difficulty shows
export const PRODUCT_SETS = {
  beginner: ['radar', 'cape', 'shear', 'stp'],
  intermediate: ['radar', 'cape', 'shear', 'srh', 'dew', 'scp', 'stp'],
  advanced: ['radar', 'cape', 'shear', 'srh', 'dew', 'lapse', 'lcl', 'scp', 'stp'],
};
const RAMPS = {
  cape: [[250, [40, 80, 200, 0]], [500, [40, 90, 220]], [1000, [40, 160, 230]], [1500, [40, 190, 110]], [2000, [150, 210, 60]], [2500, [250, 220, 40]], [3000, [255, 160, 30]], [4000, [240, 60, 40]], [5000, [255, 60, 220]]],
  shear: [[20, [40, 80, 200, 0]], [30, [40, 110, 220]], [40, [40, 190, 120]], [50, [240, 220, 50]], [60, [255, 140, 30]], [70, [235, 50, 50]], [85, [255, 70, 230]]],
  srh: [[50, [40, 80, 200, 0]], [100, [40, 120, 220]], [150, [40, 190, 120]], [250, [240, 220, 50]], [350, [255, 140, 30]], [450, [235, 50, 50]], [600, [255, 70, 230]]],
  dew: [[45, [120, 90, 60, 0]], [50, [150, 120, 70]], [55, [120, 170, 80]], [60, [50, 190, 90]], [65, [40, 160, 200]], [70, [60, 90, 230]], [75, [170, 80, 230]]],
  lapse: [[6, [80, 80, 200, 0]], [6.5, [70, 120, 220]], [7, [60, 190, 120]], [7.5, [240, 220, 50]], [8, [255, 140, 30]], [8.7, [235, 50, 50]]],
  lcl: [[2000, [120, 120, 120, 0]], [1600, [150, 150, 170]], [1300, [90, 170, 230]], [1000, [60, 200, 120]], [800, [240, 220, 50]], [600, [255, 120, 30]], [400, [240, 50, 60]]],
  scp: [[1, [40, 80, 200, 0]], [2, [40, 120, 220]], [4, [40, 190, 120]], [8, [240, 220, 50]], [12, [255, 140, 30]], [16, [235, 50, 50]], [24, [255, 70, 230]]],
  stp: [[0.5, [40, 80, 200, 0]], [1, [40, 140, 220]], [2, [40, 190, 120]], [3, [240, 220, 50]], [5, [255, 140, 30]], [7, [235, 50, 50]], [10, [255, 70, 230]]],
};
export const rampOf = k => RAMPS[k];
const LCL_UP = RAMPS.lcl.map(([v, c]) => [-v, c]);   // lower cloud bases = more color
export const HOURS = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];   // local time
export const hourLabel = h => { const hh = ((h % 24) + 24) % 24; return `${hh % 12 || 12} ${hh < 12 ? 'AM' : 'PM'}`; };

// ---- rasterize an outlook into grids (canvas does the polygon filling) ----
function rasterize(o, g) {
  const cv = document.createElement('canvas'); cv.width = g.nx; cv.height = g.ny;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const X = lon => (lon - g.x0) / g.step, Y = lat => (g.y1 - lat) / g.step;
  const layer = (list, val) => {
    ctx.clearRect(0, 0, g.nx, g.ny);
    for (const it of list) { const v = val(it); if (!v) continue; ctx.fillStyle = `rgb(${Math.min(255, Math.round(v))},0,0)`; ctx.beginPath(); it.ring.forEach(([x, y], i) => i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))); ctx.closePath(); ctx.fill(); }
    const d = ctx.getImageData(0, 0, g.nx, g.ny).data; const out = new Float32Array(g.nx * g.ny);
    for (let i = 0; i < out.length; i++) out[i] = d[i * 4];
    return out;
  };
  // draw lower values first so higher ones end on top
  const sortBy = (arr, k) => (arr || []).slice().sort((a, b) => (a[k] || 0) - (b[k] || 0));
  const cat = layer([...(o.tstm || []).map(t => ({ ring: t.ring, level: 0.6 })), ...sortBy(o.categorical, 'level')], it => it.level * 40);
  const tor = layer(sortBy(o.tornado, 'p'), it => it.p * 4), wind = layer(sortBy(o.wind, 'p'), it => it.p * 2.5), hail = layer(sortBy(o.hail, 'p'), it => it.p * 3);
  for (let i = 0; i < cat.length; i++) { cat[i] /= 40; tor[i] /= 4; wind[i] /= 2.5; hail[i] /= 3; }
  return { cat: blur(cat, g, 3), tor: blur(tor, g, 3), wind: blur(wind, g, 3), hail: blur(hail, g, 3) };
}
function blur(a, g, r) {          // two box passes ≈ gaussian
  let src = a, tmp = new Float32Array(a.length), dst = new Float32Array(a.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < g.ny; y++) { let s = 0; for (let x = -r; x <= r; x++) s += src[y * g.nx + clamp(x, 0, g.nx - 1)]; for (let x = 0; x < g.nx; x++) { tmp[y * g.nx + x] = s / (2 * r + 1); s += src[y * g.nx + Math.min(g.nx - 1, x + r + 1)] - src[y * g.nx + Math.max(0, x - r)]; } }
    for (let x = 0; x < g.nx; x++) { let s = 0; for (let y = -r; y <= r; y++) s += tmp[clamp(y, 0, g.ny - 1) * g.nx + x]; for (let y = 0; y < g.ny; y++) { dst[y * g.nx + x] = s / (2 * r + 1); s += tmp[Math.min(g.ny - 1, y + r + 1) * g.nx + x] - tmp[Math.max(0, y - r) * g.nx + x]; } }
    src = dst; dst = pass === 0 ? new Float32Array(a.length) : dst;
  }
  return src;
}
// smooth value noise 0..1
function noiseField(g, seed, scale) {
  const rng = mulberry32(seed); const P = 32, perm = Array.from({ length: P * P }, () => rng());
  const v = (i, j) => perm[((i % P + P) % P) * P + ((j % P + P) % P)];
  const out = new Float32Array(g.nx * g.ny);
  for (let y = 0; y < g.ny; y++) for (let x = 0; x < g.nx; x++) {
    let s = 0, amp = 0.6, f = 1 / scale, tot = 0;
    for (let o = 0; o < 3; o++) {
      const fx = x * f, fy = y * f, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const a = v(ix, iy) + (v(ix + 1, iy) - v(ix, iy)) * sx, b = v(ix, iy + 1) + (v(ix + 1, iy + 1) - v(ix, iy + 1)) * sx;
      s += (a + (b - a) * sy) * amp; tot += amp; amp *= 0.5; f *= 2;
    }
    out[y * g.nx + x] = s / tot;
  }
  return out;
}

// ---- the model run for one shift ----
export function makeModel(truth, sc, seedKey, bbox) {
  const rng = mulberry32(hashString('model:' + seedKey));
  const err = [(rng() - 0.5) * 2.0, (rng() - 0.5) * 1.4];        // where the model puts things vs reality (degrees)
  const pad = 4, step = 0.15;
  const g = { x0: bbox[0] - pad, x1: bbox[2] + pad, y0: bbox[1] - pad * 0.7, y1: bbox[3] + pad * 0.7, step };
  g.nx = Math.ceil((g.x1 - g.x0) / step); g.ny = Math.ceil((g.y1 - g.y0) / step);
  // shift the truth by the model error before drawing it into the grid
  const sh = r => r.map(([x, y]) => [x + err[0], y + err[1]]);
  const mo = { tstm: (truth.tstm || []).map(t => ({ ring: sh(t.ring) })), categorical: truth.categorical.map(c => ({ level: c.level, ring: sh(c.ring) })),
    tornado: (truth.tornado || []).map(c => ({ p: c.p, ring: sh(c.ring) })), wind: (truth.wind || []).map(c => ({ p: c.p, ring: sh(c.ring) })), hail: (truth.hail || []).map(c => ({ p: c.p, ring: sh(c.ring) })) };
  const base = rasterize(mo, g);
  const seed = hashString('mn:' + seedKey);
  const n = [0, 1, 2, 3, 4, 5].map(k => noiseField(g, seed + k * 977, 9 + k * 2));
  const dir = sc.motion.dir, spd = sc.motion.spd;
  const cold = /Cold-season/.test(sc.setup), qlcs = /QLCS|derecho/i.test(sc.setup);
  const startH = +sc.start.split(':')[0];
  const m = { g, err, base, n, dir, spd, cold, qlcs, startH, cache: new Map(), seedKey, cells: null, mode: sc.setup };
  return m;
}
// sample a base grid at (x - dx, y - dy) cells (to move features with time)
function sampleShift(a, g, i, j, di, dj) {
  const x = clamp(i - di, 0, g.nx - 1.001), y = clamp(j - dj, 0, g.ny - 1.001), x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const k = y0 * g.nx + x0;
  return (a[k] * (1 - tx) + a[k + 1] * tx) * (1 - ty) + (a[k + g.nx] * (1 - tx) + a[k + g.nx + 1] * tx) * ty;
}
// features drift with the storm motion through the day; instability peaks late afternoon
function hourShift(m, h) {
  const peak = m.startH + 5; const mi = m.spd * 0.45 * (h - peak);
  const [lon, lat] = offsetMiles(0, 40, mi * Math.sin(m.dir * DEG), mi * Math.cos(m.dir * DEG));
  return [lon / m.g.step, -(lat - 40) / m.g.step];
}
const diurnal = (m, h) => { const peak = m.startH + 5; const d = (h - peak) / 4.5; return clamp(0.35 + 0.65 * Math.exp(-d * d), 0.25, 1); };

export function fieldAt(m, prod, h) {
  const key = prod + ':' + h; if (m.cache.has(key)) return m.cache.get(key);
  const g = m.g, N = g.nx * g.ny, out = new Float32Array(N);
  const [di, dj] = hourShift(m, h), dn = diurnal(m, h), B = m.base, n = m.n;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const k = j * g.nx + i;
    const c = sampleShift(B.cat, g, i, j, di, dj), t = sampleShift(B.tor, g, i, j, di, dj), w = sampleShift(B.wind, g, i, j, di, dj), hl = sampleShift(B.hail, g, i, j, di, dj);
    const cape = Math.max(0, (200 + 700 * c + 8 * hl + 900 * (n[0][k] - 0.35)) * (m.cold ? 0.55 : 1) * dn);
    const shear = clamp(24 + 6.5 * c + 0.3 * w + 22 * (n[1][k] - 0.4) + (m.cold ? 15 : 0), 5, 95);
    const srh = Math.max(0, 50 + 52 * c + 16 * t + 130 * (n[2][k] - 0.35) + (m.cold ? 60 : 0)) * (h >= m.startH + 6 ? 1.18 : 0.92);
    const dew = 40 + 5.2 * c + 12 * (n[3][k] - 0.3) + (m.cold ? -4 : 0);
    const lapse = 6.0 + 0.22 * c + 0.03 * hl + 1.2 * (n[4][k] - 0.4);
    const lcl = clamp(1750 - 190 * c - 20 * t + 800 * (n[5][k] - 0.45) - (h >= m.startH + 7 ? 250 : 0), 300, 3000);
    let v;
    switch (prod) {
      case 'cape': v = cape; break; case 'shear': v = shear; break; case 'srh': v = srh; break; case 'dew': v = dew; break;
      case 'lapse': v = lapse; break; case 'lcl': v = lcl; break;
      case 'scp': v = Math.max(0, (cape / 1000) * (srh / 50) * clamp((shear - 10) / 30, 0, 1.5)); break;
      case 'stp': v = Math.max(0, (cape / 1500) * clamp((2000 - lcl) / 1000, 0, 1) * (srh / 150) * clamp((shear - 12) / 28, 0, 1.5)); break;
      default: v = 0;
    }
    out[k] = v;
  }
  m.cache.set(key, out); return out;
}
// model storms: cells that form where the ingredients are, move with the flow and fade
function modelCells(m) {
  if (m.cells) return m.cells;
  const rng = mulberry32(hashString('cells:' + m.seedKey)); const g = m.g, cells = [];
  const B = m.base.cat; let tot = 0; for (const v of B) tot += Math.max(0, v - 0.4);
  const count = Math.min(90, Math.round(tot * 0.035));
  for (let i = 0; i < count; i++) {
    let k = 0; for (let t = 0; t < 30; t++) { k = Math.floor(rng() * B.length); if (rng() < (B[k] - 0.4) / 3) break; }
    if (B[k] < 0.5) continue;
    const x = g.x0 + (k % g.nx) * g.step, y = g.y1 - Math.floor(k / g.nx) * g.step;
    const born = m.startH + 0.5 + Math.pow(rng(), 1.3) * 7 + (m.qlcs ? rng() * 2 : 0);
    cells.push({ x, y, born, life: 1.5 + rng() * 3, str: clamp(B[k] / 4 + rng() * 0.3, 0.25, 1.1), r: (m.qlcs ? 15 : 12) + rng() * 14, elong: m.qlcs ? 2.8 + rng() : 1.2 + rng() * 0.6 });
  }
  return (m.cells = cells);
}
function radarField(m, h) {
  const key = 'radar:' + h; if (m.cache.has(key)) return m.cache.get(key);
  const g = m.g, out = new Float32Array(g.nx * g.ny);
  for (const c of modelCells(m)) {
    const age = h - c.born; if (age < 0 || age > c.life) continue;
    const life = Math.sin(Math.PI * age / c.life); const mi = m.spd * age;
    const [cx, cy] = offsetMiles(c.x, c.y, mi * Math.sin(m.dir * DEG), mi * Math.cos(m.dir * DEG));
    const rMi = c.r * (0.6 + 0.4 * life), rx = rMi / 53 / g.step, ry = rMi / 69 / g.step;
    const ci = (cx - g.x0) / g.step, cj = (g.y1 - cy) / g.step; const ang = (m.dir + 90) * DEG, ca = Math.cos(ang), sa = Math.sin(ang);
    const R = Math.ceil(Math.max(rx, ry) * c.elong) + 2;
    for (let j = Math.max(0, Math.floor(cj - R)); j < Math.min(g.ny, cj + R); j++) for (let i = Math.max(0, Math.floor(ci - R)); i < Math.min(g.nx, ci + R); i++) {
      const dx = (i - ci) / rx, dy = (j - cj) / ry; const u = dx * ca + dy * sa, v = -dx * sa + dy * ca;
      const d2 = (u / c.elong) ** 2 + v * v; if (d2 > 1.4) continue;
      const dbz = (20 + 48 * c.str * life) * (1 - d2 / 1.4) + 15 * (1 - d2 / 1.4) * (m.n[0][j * g.nx + i]);
      if (dbz > out[j * g.nx + i]) out[j * g.nx + i] = dbz;
    }
  }
  m.cache.set(key, out); return out;
}
export function valueAt(m, prod, h, lon, lat) {
  const g = m.g; const i = Math.round((lon - g.x0) / g.step), j = Math.round((g.y1 - lat) / g.step);
  if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) return null;
  return (prod === 'radar' ? radarField(m, h) : fieldAt(m, prod, h))[j * g.nx + i];
}
const lerpCol = (ramp, v) => {
  if (v < ramp[0][0]) return null;
  for (let i = 1; i < ramp.length; i++) if (v < ramp[i][0]) { const [v0, c0] = ramp[i - 1], [v1, c1] = ramp[i]; const t = (v - v0) / (v1 - v0); return [0, 1, 2].map(k => c0[k] + (c1[k] - c0[k]) * t).concat([c0[3] === 0 ? 255 * t : 255]); }
  return ramp.at(-1)[1].concat([255]);
};
// a product at an hour as a small canvas (one pixel per grid cell), drawn smoothed on the map
export function productImage(m, prod, h) {
  const key = 'img:' + prod + ':' + h; if (m.cache.has(key)) return m.cache.get(key);
  const g = m.g; const cv = document.createElement('canvas'); cv.width = g.nx; cv.height = g.ny;
  const ctx = cv.getContext('2d'); const img = ctx.createImageData(g.nx, g.ny); const d = img.data;
  const f = prod === 'radar' ? radarField(m, h) : fieldAt(m, prod, h);
  const rev = prod === 'lcl'; const ramp = RAMPS[prod];
  for (let k = 0; k < f.length; k++) {
    let col = null;
    if (prod === 'radar') { if (f[k] >= 15) { const li = lutIndex(REF, f[k]); col = [REF.lut[li], REF.lut[li + 1], REF.lut[li + 2], 235]; } }
    else if (rev) col = lerpCol(LCL_UP, -f[k]);
    else col = lerpCol(ramp, f[k]);
    if (!col) continue; d[k * 4] = col[0]; d[k * 4 + 1] = col[1]; d[k * 4 + 2] = col[2]; d[k * 4 + 3] = Math.min(225, col[3] ?? 225);
  }
  ctx.putImageData(img, 0, 0); m.cache.set(key, cv); return cv;
}
export function drawProduct(ctx, view, m, prod, h, alpha = 0.7) {
  const cv = productImage(m, prod, h), g = m.g;
  const [a, b] = view.project(g.x0, g.y1), [c, d] = view.project(g.x0 + g.nx * g.step, g.y1 - g.ny * g.step);
  ctx.save(); ctx.globalAlpha = alpha; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(cv, a, b, c - a, d - b); ctx.restore();
  // shear vectors on the shear map, for detail
  if (prod === 'shear') {
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.2;
    const stepPx = 46; const ang = (m.dir - 15) * DEG;
    for (let y = Math.max(b, 0) + 20; y < Math.min(d, view.h); y += stepPx) for (let x = Math.max(a, 0) + 20; x < Math.min(c, view.w); x += stepPx) {
      const ll = view.unproject ? view.unproject(x, y) : null; if (!ll) continue; const v = valueAt(m, 'shear', h, ll[0], ll[1]); if (v == null) continue;
      const L = 6 + v * 0.28; ctx.beginPath(); ctx.moveTo(x, y); const ex = x + Math.sin(ang) * L, ey = y - Math.cos(ang) * L; ctx.lineTo(ex, ey);
      ctx.lineTo(ex - Math.sin(ang - 0.5) * 5, ey + Math.cos(ang - 0.5) * 5); ctx.moveTo(ex, ey); ctx.lineTo(ex - Math.sin(ang + 0.5) * 5, ey + Math.cos(ang + 0.5) * 5); ctx.stroke();
    }
    ctx.restore();
  }
}
// the model's view of the day as an outlook: the real outlook moved by the model's error
export function modelOutlook(truth, m) {
  const sh = r => r.map(([x, y]) => [+(x + m.err[0]).toFixed(3), +(y + m.err[1]).toFixed(3)]);
  const o = JSON.parse(JSON.stringify(truth));
  for (const k of ['categorical', 'tstm', 'tornado', 'wind', 'hail']) (o[k] || []).forEach(a => a.ring = sh(a.ring));
  for (const k of ['tornado', 'wind', 'hail']) (o.sig?.[k] || []).forEach(a => a.ring = sh(a.ring));
  o.discussion = ''; o.forecaster = null;
  return o;
}
