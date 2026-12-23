// Procedural radar fields sampled on a geo-anchored grid and colorised.
import { fbm, cellHash, miPerDegLon, DEG, clamp } from '../util/core.js';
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
function drawSquall(members, G, dbz, sq) {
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
  const cxL = lon0 + (bx0 + bx1) / 2 / mpl, cyL = lat0 + (by0 + by1) / 2 / 69.05, reach = Math.hypot(bx1 - bx0, by1 - by0) / 2 + pad;
  const seed = members[0].noise % 997;
  G.each(cxL, cyL, reach, k => {
    {
      const py = (G.lat(k) - lat0) * 69.05, px = (G.lon(k) - lon0) * mpl;
      let best = 1e9, bs = null, bt = 0;
      for (const sg of segs) {
        let t = (px - sg[0]) * sg[2] + (py - sg[1]) * sg[3]; t = t < 0 ? 0 : t > sg[4] ? sg[4] : t;
        const cx = sg[0] + sg[2] * t, cy = sg[1] + sg[3] * t; const dd = (px - cx) ** 2 + (py - cy) ** 2;
        if (dd < best) { best = dd; bs = sg; bt = t; }
      }
      const cx = bs[0] + bs[2] * bt, cy = bs[1] + bs[3] * bt;
      const dp = (px - cx) * fx + (py - cy) * fy;                        // + ahead of the line, − behind
      const along = Math.abs((px - cx) * bs[2] + (py - cy) * bs[3]);      // beyond the line's ends
      if (dp > 12 || dp < -pad) return;
      const fade = Math.exp(-((along / 6) ** 2));
      const I = bs[5] + (bs[6] - bs[5]) * (bt / bs[4]);
      const sAl = bs[7] + bt;
      const cv = 0.85 + 0.4 * fbm(sAl / 4.5, seed, 41, 2);                // individual cores along the line
      const conv = I * cv * Math.exp(-(((dp + 1.2) / (dp > -1.2 ? 2.0 : 4.5)) ** 2));
      const strat = I * (0.55 * Math.exp(-(((dp + 15) / 9) ** 2)) + 0.32 * Math.exp(-(((dp + 30) / 13) ** 2))) * (dp < -6 ? 1 : Math.exp(-(((dp + 6) / 2.5) ** 2)));
      const a = (1 - (1 - Math.min(1, conv)) * (1 - strat)) * fade;
      if (a < 0.05) return;
      const mx = 32 + I * 40, val = 6 + (mx - 6) * Math.pow(a, 0.65);
      if (val > dbz[k]) { if (dbz[k] < -90) G.touch(k); dbz[k] = val; sq[k] = 1; }
    }
  });
}


// ---------------------------------------------------------------------------------------------
// One radar's bins: 720 radials (0.5°, "super-resolution") × 334 gates of 0.6 mi (≈1 km) out to 200 mi.
// Narrow radials keep far-away storms from being smeared sideways. Bin k = gate * 720 + radial, which is also its texel in the radar's picture (x = radial, y = gate).
// ---------------------------------------------------------------------------------------------
export const NAZ = 720, DR = 0.6, MAXR = 200, NR = Math.ceil(MAXR / DR), NRP = 336;
// a site may have its own size: { naz: radials, maxr: range in miles } (e.g. one big radar for the whole map)
export const siteSize = site => { const naz = site.naz || NAZ, maxr = site.maxr || MAXR, nr = Math.ceil(maxr / DR); return { naz, maxr, nr, nrp: site.naz ? nr : NRP }; };
const trig = new Map();
// work buffers are reused between scans (a big radar has millions of bins)
const bufs = new Map();
function buf(name, n, T, fill) { let b = bufs.get(name); if (!b || b.length !== n) { b = new T(n); bufs.set(name, b); } b.fill(fill); return b; }
function tables(naz) {
  if (!trig.has(naz)) { const S = new Float64Array(naz), C = new Float64Array(naz); for (let a = 0; a < naz; a++) { const t = (a + 0.5) * 2 * Math.PI / naz; S[a] = Math.sin(t); C[a] = Math.cos(t); } trig.set(naz, [S, C]); }
  return trig.get(naz);
}
const MPL0 = miPerDegLon(37);

function radarGeom(site) {
  const { naz: NAZ, maxr: MAXR, nr: NR } = siteSize(site), [SIN, COS] = tables(NAZ);
  const mpl = miPerDegLon(site.lat), n = NAZ * NR;
  const touchedFlag = buf('touched', n, Uint8Array, 0), touched = [];
  return {
    site, mpl, n, touched, NAZ,
    lon: k => site.lon + ((k / NAZ | 0) + 0.5) * DR * SIN[k % NAZ] / mpl,
    lat: k => site.lat + ((k / NAZ | 0) + 0.5) * DR * COS[k % NAZ] / 69.05,
    touch(k) { if (!touchedFlag[k]) { touchedFlag[k] = 1; touched.push(k); } },
    each(lon, lat, reach, fn) {
      const dx = (lon - site.lon) * mpl, dy = (lat - site.lat) * 69.05, rs = Math.hypot(dx, dy);
      if (rs - reach > MAXR) return;
      const r0 = Math.max(0, Math.floor((rs - reach) / DR)), r1 = Math.min(NR - 1, Math.ceil((rs + reach) / DR));
      let a0 = 0, a1 = NAZ - 1;
      if (rs > reach) { const az = Math.atan2(dx, dy), hw = Math.asin(reach / rs); a0 = Math.floor((az - hw) / (2 * Math.PI) * NAZ - 0.5); a1 = Math.ceil((az + hw) / (2 * Math.PI) * NAZ + 0.5); }
      for (let r = r0; r <= r1; r++) for (let aa = a0; aa <= a1; aa++) fn(r * NAZ + (((aa % NAZ) + NAZ) % NAZ));
    },
  };
}
// does any echo reach this radar's coverage? (cheap check before doing the work)
export function radarHasWeather(site, sim) {
  const mpl = miPerDegLon(site.lat);
  for (const s of sim.storms) {
    if (s.intensity < 0.03) continue;
    const reach = s.type === 'stratiform' ? s.R * 3 : s.type === 'line' ? 60 : 45;
    if (Math.hypot((s.lon - site.lon) * mpl, (s.lat - site.lat) * 69.05) < siteSize(site).maxr + reach) return true;
  }
  return false;
}
// ---- the weather at every bin of one radar ----
export function computeRadar(site, sim, mode) {
  const G = radarGeom(site), n = G.n;
  const dbz = buf('dbz', n, Float32Array, -99), vel = buf('vel', n, Float32Array, 0), ccx = buf('ccx', n, Float32Array, 0), sq = buf('sq', n, Uint8Array, 0);
  const mpl0 = MPL0, sc = sim.scenario; const drift = sim.t / 3600 * sc.motion.spd;
  const dX = drift * Math.sin(sc.motion.dir * DEG), dY = drift * Math.cos(sc.motion.dir * DEG);
  // echoes
  const groups = new Map();
  for (const s of sim.storms) if (s.group && s.intensity >= 0.03) (groups.get(s.group) || groups.set(s.group, []).get(s.group)).push(s);
  for (const [, mem] of groups) if (mem.length >= 2) drawSquall(mem, G, dbz, sq);
  for (const s of sim.storms) {
    if (s.intensity < 0.03) continue;
    if (s.group && groups.get(s.group)?.length >= 2) continue;
    const f = frame(s); const R = s.R * (0.55 + 0.45 * Math.min(1, s.intensity * 1.3));
    const reach = s.type === 'line' ? Math.max(s.lineLen * 1.25, 7 * R) : s.type === 'stratiform' ? s.R * Math.max(s.shape.ax, s.shape.ay) * 2.1 : 7.5 * R * Math.max(1, s.shape.size);
    const [mlon, mlat] = mesoPos(sim, s); const [mu, mv] = toLocal(s, f, mlon, mlat);
    const tt = (sim.t - s.born) / 5400 + (s.noise % 97);
    const mx = s.type === 'stratiform' ? 20 + s.intensity * 16 : s.type === 'pulse' ? 26 + s.intensity * 40 : 30 + s.intensity * (s.type === 'line' ? 34 : 44) + s.meso * 3;
    G.each(s.lon, s.lat, reach, k => {
      const dx = (G.lon(k) - s.lon) * f.mpl, dy = (G.lat(k) - s.lat) * 69.05;
      const u = dx * f.sn + dy * f.c, v = dx * f.c - dy * f.sn;
      const a = stormDbzAt(s, u, v, mu, mv, R, tt);
      if (a < 0.05) return;
      const val = 6 + (mx - 6) * Math.pow(a, 0.75);
      if (val > dbz[k]) { if (dbz[k] < -90) G.touch(k); dbz[k] = dbz[k] > 0 ? val + 1.5 : val; }
    });
  }
  // texture, clutter, CC
  const rlon = site.lon, rlat = site.lat, mplR = miPerDegLon(rlat);
  if (mode !== 'REF') for (let k = 0; k < Math.ceil(55 / DR) * G.NAZ; k++) G.touch(k);   // clear-air clutter near the radar
  const list = G.touched;
  for (const k of list) {
    const lon = G.lon(k), lat = G.lat(k), nx = lon * mpl0 - dX, ny = lat * 69.05 - dY;
    const sp = cellHash(Math.floor(lon * 110), Math.floor(lat * 140), sim.t / 120 | 0);
    let d = dbz[k];
    if (d > 0) {
      const nz = fbm(nx / 1.7, ny / 1.7, 7, 3) - 0.5, nz2 = fbm(nx / 6, ny / 6, 9, 2) - 0.5;
      const tk = sq[k] ? 0.45 : 1;
      d += (nz * 13 + nz2 * 10) * tk + (sp - 0.5) * 7; if (d < 6) d = -99; dbz[k] = d;
    }
    const rr = Math.hypot((lon - rlon) * mplR, (lat - rlat) * 69.05);
    if (d < 6 && rr < 55) ccx[k] = sp < 0.55 * (1 - rr / 55) + 0.2 ? -1 : 0;
    if (d > 6) {
      let cc = 0.985 + (sp - 0.5) * 0.05;
      if (d < 20) cc -= (20 - d) / 14 * 0.12 * sp;
      if (d > 60) cc -= (d - 60) * 0.006;
      if (sp > 0.96) cc = 0.86 + sp * 0.05;
      ccx[k] = cc;
    }
  }
  // debris balls
  for (const t of sim.tornadoes) {
    if (!t.active || sim.t - t.start < 60 || t.wind < 90) continue;
    // debris signature: bigger for wider and stronger tornadoes, and it grows as debris is lofted over the first ~10 minutes
    const grow = 0.55 + 0.45 * Math.min(1, (sim.t - t.start) / 600);
    const rad = (0.7 + t.width / 1760 * 2.2 + (t.wind - 90) / 75) * grow, mpl = miPerDegLon(t.lat);
    G.each(t.lon, t.lat, rad * 1.6, k => {
      const lk = G.lon(k), ak = G.lat(k);
      const dd = Math.hypot((lk - t.lon) * mpl, (ak - t.lat) * 69.05) / rad; if (dd > 1.6) return;
      const sp = cellHash(Math.floor(lk * 300), Math.floor(ak * 300), sim.t / 30 | 0);
      G.touch(k);
      if (dd < 1) { ccx[k] = 0.5 + sp * 0.22 + dd * 0.1; /* 0.5–0.8: blue/purple on the CC scale */ if (t.wind > 135) dbz[k] = Math.max(dbz[k], 52 + sp * 14 - dd * 6); }
      else if (sp < (1.6 - dd) * 0.9) ccx[k] = Math.min(ccx[k] || 0.9, 0.62 + sp * 0.22);
    });
  }
  // velocity (toward / away from this bin's radar)
  if (mode === 'VEL') {
    const env = (sc.motion.spd * 0.75 + 12) * KT; const edx = Math.sin(sc.motion.dir * DEG), edy = Math.cos(sc.motion.dir * DEG);
    for (const k of list) {
      if (dbz[k] < 6 && ccx[k] !== -1) continue;
      const lk = G.lon(k), ak = G.lat(k);
      const rdx = (lk - rlon) * mplR, rdy = (ak - rlat) * 69.05, rr = Math.hypot(rdx, rdy) || 1;
      const nz = fbm(lk * 14, ak * 18, 3, 2);
      const ws = env * (0.35 + 1.1 * nz) * Math.min(1, 0.45 + rr / 120);
      vel[k] = ws * (edx * rdx + edy * rdy) / rr + (cellHash(Math.floor(lk * 200), Math.floor(ak * 200), 5) - 0.5) * 9;
    }
    const vortex = (lon, lat, vmax, rc, reachR) => {
      const mpl = miPerDegLon(lat);
      G.each(lon, lat, reachR, k => {
        if (dbz[k] < 6 && ccx[k] !== -1) return;
        const lk = G.lon(k), ak = G.lat(k);
        const dx = (lk - lon) * mpl, dy = (ak - lat) * 69.05; const r = Math.hypot(dx, dy) || 0.01;
        if (r > reachR) return;
        const vt = r < rc ? vmax * r / rc : vmax * Math.pow(rc / r, 0.6) * Math.max(0, 1 - ((r - rc) / (reachR - rc)) ** 2);
        const tx = -dy / r, ty = dx / r;
        const rdx = (lk - rlon) * mplR, rdy = (ak - rlat) * 69.05, rr = Math.hypot(rdx, rdy) || 1;
        vel[k] += vt * (tx * rdx + ty * rdy) / rr;
      });
    };
    for (const s of sim.storms) {
      if (s.meso < 0.25) continue;
      const [mlon, mlat] = mesoPos(sim, s);
      vortex(mlon, mlat, (12 + 100 * Math.pow(s.meso, 1.7)) * (0.55 + 0.45 * s.intensity) * (0.55 + 0.45 * Math.min(1, s.shape.rotK)), 0.9 + s.R * (0.12 + 0.12 * s.meso), s.R * (1.6 + 1.2 * s.meso));
      if (s.tornadoId) { const t = sim.tornadoById.get(s.tornadoId); if (t?.active) vortex(t.lon, t.lat, t.wind * KT * 0.55, Math.max(0.3, t.width / 1760), 2.2); }
    }
  }
  // the radar's picture (x = radial, y = gate) and compact values for the hover readout
  const { naz: tw, nrp: th } = siteSize(site), rgba = new Uint8Array(tw * th * 4), q = new Int8Array(n * 3);
  const table = mode === 'VEL' ? VEL : mode === 'CC' ? CC : REF; const lut = table.lut;
  for (const k of list) {
    q[k * 3] = Math.max(-128, Math.min(127, Math.round(dbz[k] < 0 ? -128 : dbz[k])));
    q[k * 3 + 1] = Math.max(-128, Math.min(127, Math.round(vel[k] / 1.2)));
    q[k * 3 + 2] = ccx[k] === -1 ? -1 : Math.round(ccx[k] * 100);
    let val, alpha = 225;
    if (mode === 'REF') { val = dbz[k]; if (val < 6) continue; }
    else if (mode === 'VEL') { if (dbz[k] < 6 && ccx[k] !== -1) continue; val = vel[k]; if (ccx[k] === -1 && dbz[k] < 6) alpha = 150; }
    else { const c = ccx[k]; if (c === 0) continue; if (c === -1) { val = 0.3 + cellHash(Math.floor(G.lon(k) * 200), Math.floor(G.lat(k) * 200), sim.t / 60 | 0) * 0.55; alpha = 140; } else val = c; }
    const li = lutIndex(table, val), o = k * 4;
    rgba[o] = lut[li]; rgba[o + 1] = lut[li + 1]; rgba[o + 2] = lut[li + 2]; rgba[o + 3] = alpha;
  }
  return { id: site.id, rgba, q };
}
