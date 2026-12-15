// Procedural radar fields sampled on a geo-anchored grid and colorised.
import { fbm, cellHash, miPerDegLon, DEG, clamp } from '../util/core.js';
import { mercX, mercY, invMercY } from '../map/MapView.js';
import { REF, VEL, CC, lutIndex } from './colortables.js';
import { frame, toLocal, mesoPos } from '../sim/storms.js';

const KT = 0.868976;

const g = (x, y, sx, sy) => Math.exp(-((x / sx) ** 2) - ((y / sy) ** 2));

// Per-storm domain warp: bends the storm's coordinates with slowly drifting noise so no two
// echoes are clean ovals, and each one slowly changes shape as it ages.
const WARP = { pulse: 0.6, multicell: 0.5, supercell: 0.22, stratiform: 0.5 };
function warpUV(s, u, v, L, tt) {
  // bend the outer echo more than the middle, so cores and hooks stay put while the edges go irregular
  const sd = s.noise % 997, sc = L * 1.15, k = (WARP[s.type] ?? 0.3) * (1 + 0.4 * Math.min(4, Math.hypot(u, v) / L));
  const x = u / sc, y = v / sc;
  const wx = fbm(x + tt, y, sd, 3) - 0.5, wy = fbm(x, y - tt, sd + 17, 3) - 0.5;
  return [u + wx * 2.4 * k * L, v + wy * 2.4 * k * L];
}
// ragged, broken edges: weak echo gets patchy, strong cores stay solid
function ragged(s, a, u, v, L, tt, holes) {
  if (a > 0.75) return a;
  const sd = s.noise % 991, n = fbm(u / (L * 0.33) - tt, v / (L * 0.33), sd + 5, 3);
  const w = 1 - a / 0.75; // 1 at the fringe, 0 near the core
  return a * (1 - w * holes * clamp((0.62 - n) * 2.6, 0, 1));
}

function stormDbzAt(s, u0, v0, mu, mv, R, tt = 0) {
  // returns 0..1 echo strength; shape varies per storm (see storms.js makeShape)
  const sh = s.shape; let a;
  const ou0 = u0, ov0 = v0;
  if (s.type === 'line') { // lone squall-line member (the rest of its line has gone)
    const L = s.lineLen; const bowU = s.bow * 1.6 * (1 - (v0 / L) ** 2);
    let ce = Math.exp(-(((u0 - bowU) / (0.85 * R)) ** 2)) * Math.exp(-((v0 / L) ** 6));
    for (const gp of sh.gaps) ce *= 1 - gp.d * Math.exp(-(((v0 / L - gp.v) / gp.w) ** 2));
    const st = 0.55 * Math.exp(-(((u0 + 2.6 * R) / (2.4 * R)) ** 2)) * Math.exp(-((v0 / (L * 1.15)) ** 6));
    return 1 - (1 - ce) * (1 - st);
  }
  const k = sh.skew * DEG, c = Math.cos(k), sn = Math.sin(k);
  if (s.type === 'stratiform') { // broad, lumpy shield of rain with heavier bands and gaps
    const A = s.R * sh.ax, B = s.R * sh.ay, L = Math.min(A, B);
    [u0, v0] = warpUV(s, u0, v0, L, tt * 0.6);
    const u = u0 * c - v0 * sn, v = u0 * sn + v0 * c;
    const q = (u / A) ** 2 + (v / B) ** 2;
    if (q > 4.5) return 0;
    let r = 0.85 * Math.exp(-(q ** 1.1));
    const sd = s.noise % 983;
    const patch = fbm(ou0 / (L * 0.45) + tt, ov0 / (L * 0.45), sd + 9, 4);   // gaps and thin spots
    r *= clamp(0.25 + 1.35 * patch, 0, 1.15);
    const band = fbm(ou0 / (L * 0.18) - tt, ov0 / (L * 0.32), sd + 21, 3);  // embedded heavier rain
    r += 0.32 * clamp((band - 0.6) * 4, 0, 1) * Math.min(1, r * 2.2);
    return ragged(s, Math.min(1, r), ou0, ov0, L * 0.5, tt, 0.85);
  }
  const Rs0 = R * sh.size;
  [u0, v0] = warpUV(s, u0, v0, Rs0, tt);
  const u = u0 * c - v0 * sn, v = u0 * sn + v0 * c;
  const Rs = Rs0;
  const core = g(u - 0.2 * Rs, v, sh.coreU * Rs, sh.coreV * Rs);
  const ffd = sh.ffdStr * g(u - sh.ffdLen * 0.85 * Rs, v + sh.ffdSide * Rs, sh.ffdLen * Rs, 1.3 * Rs);
  const anv = sh.anvil * g(u - 3.4 * Rs, v + 0.25 * Rs, 3.1 * Rs, 2.1 * Rs);
  const rfd = sh.rfd * g(u + 1.4 * Rs, v - 0.1 * Rs, 1.3 * Rs, 0.95 * Rs);
  let q = (1 - core) * (1 - ffd) * (1 - anv) * (1 - rfd);
  for (const bl of sh.blobs) q *= 1 - bl.k * g(u - bl.u * Rs, v - bl.v * Rs, bl.s * Rs * 1.2, bl.s * Rs);
  a = 1 - q;
  a = ragged(s, a, ou0, ov0, Rs, tt, s.type === 'supercell' ? 0.6 : 0.75);
  if (s.type === 'supercell' && s.meso > 0.3) {
    const du = ou0 - mu, dv = ov0 - mv, d = Math.hypot(du, dv);
    const phi = Math.atan2(dv, du) / DEG; // 0 = forward, 90 = right of motion
    const m = clamp((s.meso - 0.3) / 0.35, 0, 1); const hs = sh.hookScale;
    if (hs > 0 && sh.style !== 'hp') {
      const rh0 = (0.3 + 0.35 * hs) * R;
      // carve the inflow notch (ahead and right of the rotation) and the weak-echo hole inside the curl
      if (phi > -20 && phi < 130) {
        const w = Math.sin(Math.PI * (phi + 20) / 150) * Math.exp(-(((d - 0.7 * rh0) / (1.0 * rh0)) ** 2));
        a *= 1 - m * Math.min(0.95, 0.55 + 0.35 * hs) * w;
      }
      a *= 1 - 0.55 * m * Math.exp(-((d / (0.6 * rh0)) ** 2));
      // the hook: a band that leaves the core, wraps behind and to the right, and spirals in to the tornado
      const sweep = 230 + 70 * hs;
      const psi = ((-40 - phi) % 360 + 360) % 360;
      if (psi < sweep) {
        const f = psi / sweep;
        const r = rh0 * (1 - 0.86 * Math.pow(f, 1.05));
        const wd = (0.11 + 0.06 * hs) * R * (1 - 0.45 * f) + 0.15;
        const amp = (0.5 + 0.42 * m) * Math.min(1, psi / 20) * (0.8 + 0.3 * f);
        a = 1 - (1 - a) * (1 - clamp(amp * Math.exp(-(((d - r) / wd) ** 2)), 0, 0.94));
      }
    } else if (sh.style === 'hp') {
      a = 1 - (1 - a) * (1 - 0.6 * m * Math.exp(-((d / (0.55 * R)) ** 2))); // rain-wrapped rotation
    } else if (phi > -15 && phi < 125) {
      const w = Math.sin(Math.PI * (phi + 15) / 140) * Math.exp(-(((d - 0.4 * R) / (0.6 * R)) ** 2));
      a *= 1 - 0.35 * m * w; // no hook: just a gentle inflow notch
    }
  }
  return a;
}

// Continuous squall line through all living members of a line group.
function drawSquall(members, ctx) {
  const { lons, lats, cols, rows, colOf, rowOf, dbz, sq } = ctx;
  members.sort((x, y) => x.gi - y.gi);
  const lat0 = members[0].lat, lon0 = members[0].lon, mpl = miPerDegLon(lat0);
  let fx = 0, fy = 0; for (const m of members) { fx += Math.sin(m.dir * DEG); fy += Math.cos(m.dir * DEG); }
  const fl = Math.hypot(fx, fy) || 1; fx /= fl; fy /= fl;
  // backbone (smoothed), with intensity carried along
  let P = members.map(m => [(m.lon - lon0) * mpl, (m.lat - lat0) * 69.05, m.intensity]);
  for (let it = 0; it < 2; it++) {
    const Q = [P[0]];
    for (let i = 0; i < P.length - 1; i++) { const a = P[i], b = P[i + 1]; Q.push(a.map((v, k) => 0.75 * v + 0.25 * b[k]), a.map((v, k) => 0.25 * v + 0.75 * b[k])); }
    Q.push(P.at(-1)); P = Q;
  }
  const segs = []; let acc = 0;
  for (let i = 0; i < P.length - 1; i++) { const [x0, y0, i0] = P[i], [x1, y1, i1] = P[i + 1]; const L = Math.hypot(x1 - x0, y1 - y0) || 0.01; segs.push([x0, y0, (x1 - x0) / L, (y1 - y0) / L, L, i0, i1, acc]); acc += L; }
  let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9; for (const [x, y] of P) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); }
  const pad = 48;
  const c0 = Math.max(0, colOf(lon0 + (bx0 - pad) / mpl)), c1 = Math.min(cols - 1, colOf(lon0 + (bx1 + pad) / mpl));
  const r0 = Math.max(0, rowOf(lat0 + (by1 + pad) / 69.05)), r1 = Math.min(rows - 1, rowOf(lat0 + (by0 - pad) / 69.05));
  const seed = members[0].noise % 997;
  for (let j = r0; j <= r1; j++) {
    const py = (lats[j] - lat0) * 69.05;
    for (let i = c0; i <= c1; i++) {
      const px = (lons[i] - lon0) * mpl;
      let best = 1e9, bs = null, bt = 0;
      for (const sg of segs) {
        let t = (px - sg[0]) * sg[2] + (py - sg[1]) * sg[3]; t = t < 0 ? 0 : t > sg[4] ? sg[4] : t;
        const cx = sg[0] + sg[2] * t, cy = sg[1] + sg[3] * t; const dd = (px - cx) ** 2 + (py - cy) ** 2;
        if (dd < best) { best = dd; bs = sg; bt = t; }
      }
      const cx = bs[0] + bs[2] * bt, cy = bs[1] + bs[3] * bt;
      const dp = (px - cx) * fx + (py - cy) * fy;                        // + ahead of the line, − behind
      const along = Math.abs((px - cx) * bs[2] + (py - cy) * bs[3]);      // beyond the line's ends
      if (dp > 12 || dp < -pad) continue;
      const fade = Math.exp(-((along / 6) ** 2));
      const I = bs[5] + (bs[6] - bs[5]) * (bt / bs[4]);
      const sAl = bs[7] + bt;
      const cv = 0.85 + 0.4 * fbm(sAl / 4.5, seed, 41, 2);                // individual cores along the line
      const conv = I * cv * Math.exp(-(((dp + 1.2) / (dp > -1.2 ? 2.0 : 4.5)) ** 2));
      const strat = I * (0.55 * Math.exp(-(((dp + 15) / 9) ** 2)) + 0.32 * Math.exp(-(((dp + 30) / 13) ** 2))) * (dp < -6 ? 1 : Math.exp(-(((dp + 6) / 2.5) ** 2)));
      const a = (1 - (1 - Math.min(1, conv)) * (1 - strat)) * fade;
      if (a < 0.05) continue;
      const mx = 32 + I * 40, val = 6 + (mx - 6) * Math.pow(a, 0.65);
      const k = j * cols + i; if (val > dbz[k]) { dbz[k] = val; sq[k] = 1; }
    }
  }
}

export class RadarRenderer {
  constructor() {
    this.canvas = document.createElement('canvas'); this.ctx = this.canvas.getContext('2d');
    this.dbz = null; this.mode = 'REF'; this.site = null; this.cs = 4; this.gx0 = 0; this.gy0 = 0;
    this.lastKey = '';
  }

  render(view, sim, mode, site) {
    this.mode = mode; this.site = site;
    const W = view.W, mpl0 = miPerDegLon(view.center()[1]);
    // cell size ≈ 0.55 mi gates, clamped to 3–9 screen px
    const cs = clamp(Math.round(view.pxPerMile(view.center()[1]) * 0.55), 4, 9); this.cs = cs;
    const pad = this.pad = 160; // render a margin so small camera moves don't need a re-render
    const left = view.cx * W - view.w / 2 - pad, top = view.cy * W - view.h / 2 - pad;
    const gx0 = Math.floor(left / cs), gy0 = Math.floor(top / cs);
    const cols = Math.ceil((view.w + 2 * pad) / cs) + 2, rows = Math.ceil((view.h + 2 * pad) / cs) + 2;
    this.rcx = view.cx; this.rcy = view.cy; this.rzoom = view.zoom;
    this.gx0 = gx0; this.gy0 = gy0; this.W = W; this.left = left; this.top = top;
    const n = cols * rows;
    if (!this.dbz || this.dbz.length < n) { this.dbz = new Float32Array(n); this.vel = new Float32Array(n); this.ccx = new Float32Array(n); this.sq = new Uint8Array(n); }
    this.sq.fill(0, 0, n);
    const dbz = this.dbz, vel = this.vel, ccx = this.ccx; dbz.fill(-99, 0, n); vel.fill(0, 0, n); ccx.fill(0, 0, n);
    const lons = new Float64Array(cols), lats = new Float64Array(rows);
    for (let i = 0; i < cols; i++) lons[i] = ((gx0 + i + 0.5) * cs / W) * 360 - 180;
    for (let j = 0; j < rows; j++) lats[j] = invMercY((gy0 + j + 0.5) * cs / W);
    const colOf = lon => Math.floor((mercX(lon) * W) / cs) - gx0, rowOf = lat => Math.floor((mercY(lat) * W) / cs) - gy0;
    const sc = sim.scenario; const drift = sim.t / 3600 * sc.motion.spd;
    const dX = drift * Math.sin(sc.motion.dir * DEG), dY = drift * Math.cos(sc.motion.dir * DEG);

    // ---- echoes ----
    const groups = new Map();
    for (const s of sim.storms) if (s.group && s.intensity >= 0.03) (groups.get(s.group) || groups.set(s.group, []).get(s.group)).push(s);
    for (const [, mem] of groups) if (mem.length >= 2) drawSquall(mem, { lons, lats, cols, rows, colOf, rowOf, dbz, sq: this.sq });
    for (const s of sim.storms) {
      if (s.intensity < 0.03) continue;
      if (s.group && groups.get(s.group)?.length >= 2) continue;
      const f = frame(s); const R = s.R * (0.55 + 0.45 * Math.min(1, s.intensity * 1.3));
      const reach = s.type === 'line' ? Math.max(s.lineLen * 1.25, 7 * R) : s.type === 'stratiform' ? s.R * Math.max(s.shape.ax, s.shape.ay) * 2.1 : 7.5 * R * Math.max(1, s.shape.size);
      const c0 = Math.max(0, colOf(s.lon - reach / f.mpl)), c1 = Math.min(cols - 1, colOf(s.lon + reach / f.mpl));
      const r0 = Math.max(0, rowOf(s.lat + reach / 69)), r1 = Math.min(rows - 1, rowOf(s.lat - reach / 69));
      if (c0 > c1 || r0 > r1) continue;
      const [mlon, mlat] = mesoPos(sim, s); const [mu, mv] = toLocal(s, f, mlon, mlat);
      const tt = (sim.t - s.born) / 5400 + (s.noise % 97);
      const mx = s.type === 'stratiform' ? 20 + s.intensity * 16 : s.type === 'pulse' ? 26 + s.intensity * 40 : 30 + s.intensity * (s.type === 'line' ? 34 : 44) + s.meso * 3;
      for (let j = r0; j <= r1; j++) {
        const dy = (lats[j] - s.lat) * 69.05;
        for (let i = c0; i <= c1; i++) {
          const dx = (lons[i] - s.lon) * f.mpl;
          const u = dx * f.sn + dy * f.c, v = dx * f.c - dy * f.sn;
          const a = stormDbzAt(s, u, v, mu, mv, R, tt);
          if (a < 0.05) continue;
          const val = 6 + (mx - 6) * Math.pow(a, 0.75);
          const k = j * cols + i; if (val > dbz[k]) dbz[k] = dbz[k] > 0 ? val + 1.5 : val;
        }
      }
    }
    // ---- texture, clutter, CC ----
    const rlon = site?.lon ?? view.center()[0], rlat = site?.lat ?? view.center()[1];
    const mplR = miPerDegLon(rlat);
    for (let j = 0; j < rows; j++) {
      const lat = lats[j], ny = lat * 69.05 - dY;
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i; const lon = lons[i]; const nx = lon * mpl0 - dX;
        const sp = cellHash(Math.floor(lon * 110), Math.floor(lat * 140), sim.t / 120 | 0);
        let d = dbz[k];
        if (d > 0) {
          const nz = fbm(nx / 1.7, ny / 1.7, 7, 3) - 0.5, nz2 = fbm(nx / 6, ny / 6, 9, 2) - 0.5;
          const tk = this.sq[k] ? 0.45 : 1; // squall lines keep a cleaner, continuous look
          d += (nz * 13 + nz2 * 10) * tk + (sp - 0.5) * 7; if (d < 6) d = -99; dbz[k] = d;
        }
        // clear-air clutter near the radar site (visible in velocity / CC)
        const rdx = (lon - rlon) * mplR, rdy = (lat - rlat) * 69.05, rr = Math.hypot(rdx, rdy);
        if (d < 6 && rr < 55) ccx[k] = sp < 0.55 * (1 - rr / 55) + 0.2 ? -1 : 0;
        // CC: precip high, edges and hail lower
        if (d > 6) {
          let cc = 0.985 + (sp - 0.5) * 0.05;
          if (d < 20) cc -= (20 - d) / 14 * 0.12 * sp;
          if (d > 60) cc -= (d - 60) * 0.006;
          if (sp > 0.96) cc = 0.86 + sp * 0.05;
          ccx[k] = cc;
        }
      }
    }
    // ---- debris balls (CC + reflectivity) ----
    for (const t of sim.tornadoes) {
      if (!t.active || sim.t - t.start < 90 || t.wind < 95) continue;
      const rad = 0.25 + t.width / 1760 * 1.1 + (t.wind - 95) / 260;
      const mpl = miPerDegLon(t.lat); const c0 = colOf(t.lon - rad * 1.6 / mpl), c1 = colOf(t.lon + rad * 1.6 / mpl), r0 = rowOf(t.lat + rad * 1.6 / 69), r1 = rowOf(t.lat - rad * 1.6 / 69);
      for (let j = Math.max(0, r0); j <= Math.min(rows - 1, r1); j++) for (let i = Math.max(0, c0); i <= Math.min(cols - 1, c1); i++) {
        const dd = Math.hypot((lons[i] - t.lon) * mpl, (lats[j] - t.lat) * 69.05) / rad; if (dd > 1.6) continue;
        const k = j * cols + i; const sp = cellHash(i + this.gx0, j + this.gy0, sim.t / 30 | 0);
        if (dd < 1) { ccx[k] = 0.32 + sp * 0.42 + dd * 0.1; if (t.wind > 135) dbz[k] = Math.max(dbz[k], 52 + sp * 14 - dd * 6); }
        else if (sp < (1.6 - dd) * 0.8) ccx[k] = Math.min(ccx[k] || 0.9, 0.6 + sp * 0.3);
      }
    }
    // ---- velocity ----
    if (mode === 'VEL') {
      const env = (sc.motion.spd * 0.75 + 12) * KT; const edx = Math.sin(sc.motion.dir * DEG), edy = Math.cos(sc.motion.dir * DEG);
      for (let j = 0; j < rows; j++) {
        const rdy = (lats[j] - rlat) * 69.05;
        for (let i = 0; i < cols; i++) {
          const k = j * cols + i; if (dbz[k] < 6 && ccx[k] !== -1) continue;
          const rdx = (lons[i] - rlon) * mplR; const rr = Math.hypot(rdx, rdy) || 1;
          const nz = fbm(lons[i] * 14, lats[j] * 18, 3, 2);
          const ws = env * (0.35 + 1.1 * nz) * Math.min(1, 0.45 + rr / 120);
          vel[k] = ws * (edx * rdx + edy * rdy) / rr + (cellHash(i + gx0, j + gy0, 5) - 0.5) * 9;
        }
      }
      const vortex = (lon, lat, vmax, rc, reachR) => {
        const mpl = miPerDegLon(lat); const c0 = colOf(lon - reachR / mpl), c1 = colOf(lon + reachR / mpl), r0 = rowOf(lat + reachR / 69), r1 = rowOf(lat - reachR / 69);
        for (let j = Math.max(0, r0); j <= Math.min(rows - 1, r1); j++) for (let i = Math.max(0, c0); i <= Math.min(cols - 1, c1); i++) {
          const k = j * cols + i; if (dbz[k] < 6 && ccx[k] !== -1) continue;
          const dx = (lons[i] - lon) * mpl, dy = (lats[j] - lat) * 69.05; const r = Math.hypot(dx, dy) || 0.01;
          if (r > reachR) continue;
          const vt = r < rc ? vmax * r / rc : vmax * Math.pow(rc / r, 0.6) * Math.max(0, 1 - ((r - rc) / (reachR - rc)) ** 2);
          const tx = -dy / r, ty = dx / r; // counter-clockwise (cyclonic)
          const rdx = (lons[i] - rlon) * mplR, rdy = (lats[j] - rlat) * 69.05, rr = Math.hypot(rdx, rdy) || 1;
          vel[k] += vt * (tx * rdx + ty * rdy) / rr;
        }
      };
      for (const s of sim.storms) {
        if (s.meso < 0.25) continue;
        const [mlon, mlat] = mesoPos(sim, s);
        vortex(mlon, mlat, (12 + 100 * Math.pow(s.meso, 1.7)) * (0.55 + 0.45 * s.intensity) * (0.55 + 0.45 * Math.min(1, s.shape.rotK)), 0.9 + s.R * (0.12 + 0.12 * s.meso), s.R * (1.6 + 1.2 * s.meso));
        if (s.tornadoId) { const t = sim.tornadoById.get(s.tornadoId); if (t?.active) vortex(t.lon, t.lat, t.wind * KT * 0.55, Math.max(0.3, t.width / 1760), 2.2); }
      }
    }
    // ---- colorise ----
    if (this.canvas.width !== cols || this.canvas.height !== rows) { this.canvas.width = cols; this.canvas.height = rows; }
    if (!this.img || this.img.width !== cols || this.img.height !== rows) this.img = this.ctx.createImageData(cols, rows);
    const img = this.img; const px = img.data; px.fill(0);
    const table = mode === 'VEL' ? VEL : mode === 'CC' ? CC : REF; const lut = table.lut;
    for (let k = 0; k < n; k++) {
      let val, alpha = 225;
      if (mode === 'REF') { val = dbz[k]; if (val < 6) continue; }
      else if (mode === 'VEL') { if (dbz[k] < 6 && ccx[k] !== -1) continue; val = vel[k]; if (ccx[k] === -1 && dbz[k] < 6) alpha = 150; }
      else { const c = ccx[k]; if (c === 0) continue; if (c === -1) { val = 0.3 + cellHash(k, 3, sim.t / 60 | 0) * 0.55; alpha = 140; } else val = c; }
      const li = lutIndex(table, val), o = k * 4;
      px[o] = lut[li]; px[o + 1] = lut[li + 1]; px[o + 2] = lut[li + 2]; px[o + 3] = alpha;
    }
    this.ctx.putImageData(img, 0, 0);
    this.cols = cols; this.rows = rows;
  }

  draw(view, ctx, opacity = 0.92) {
    if (!this.cols) return;
    const W = view.W, left = view.cx * W - view.w / 2, top = view.cy * W - view.h / 2;
    const scale = W / this.W; // allow cheap transform while waiting for next render
    const x = (this.gx0 * this.cs * scale) - left, y = (this.gy0 * this.cs * scale) - top;
    ctx.save(); ctx.imageSmoothingEnabled = false; ctx.globalAlpha = opacity;
    ctx.drawImage(this.canvas, x, y, this.cols * this.cs * scale, this.rows * this.cs * scale);
    ctx.restore();
  }

  // value readout at a lon/lat (for the hover inspector)
  sample(view, lon, lat) {
    if (!this.cols) return null;
    const i = Math.floor(mercX(lon) * this.W / this.cs) - this.gx0, j = Math.floor(mercY(lat) * this.W / this.cs) - this.gy0;
    if (i < 0 || j < 0 || i >= this.cols || j >= this.rows) return null;
    const k = j * this.cols + i; return { dbz: this.dbz[k], vel: this.vel[k], cc: this.ccx[k] };
  }
}

// does the cached radar image still cover the view?
RadarRenderer.prototype.covers = function (view) {
  if (!this.cols || this.rzoom !== view.zoom) return false;
  const dx = Math.abs(view.cx - this.rcx) * view.W, dy = Math.abs(view.cy - this.rcy) * view.W;
  return dx < this.pad - 4 && dy < this.pad - 4;
};
