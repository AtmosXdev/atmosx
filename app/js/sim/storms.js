// Storm cells: creation, lifecycle and motion.
// Types: supercell, multicell, line (member of a squall line group), pulse (scattered
// garden-variety storm), stratiform (large area of light rain).
import { offsetMiles, DEG, clamp, miPerDegLon, mulberry32 } from '../util/core.js';
import { catAt, probAt, sigAt } from './outlook.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const cellId = i => LETTERS[i % 26] + Math.floor(i / 26);

export function createStorm(sim, o) {
  const rng = sim.rng; const i = sim.stormSeq++;
  const type = o.type || 'supercell';
  const s = {
    id: cellId(i), n: i, type, lon: o.lon, lat: o.lat,
    dir: o.dir, spd: o.spd, baseDir: o.dir, baseSpd: o.spd,
    born: o.t - (o.age0 || 0), life: o.life || rng.range(5400, 13000),
    maxI: o.maxI ?? rng.range(0.72, 1.0),
    R: type === 'line' ? rng.range(2.5, 4) : type === 'pulse' ? rng.range(2.0, 4.2) : type === 'stratiform' ? rng.range(45, 80) : rng.range(4.5, 8.5),
    lineLen: type === 'line' ? rng.range(14, 26) : 0,
    bow: type === 'line' ? rng.range(0, 1) : 0,
    group: o.group || null, gi: o.gi ?? 0, spdK: o.spdK ?? 1,
    tp: o.tp ?? 0.4, sig: o.sig || 0,
    meso: 0, intensity: 0, tornadoId: null, cooldown: 0, tornadoCount: 0,
    history: [], alive: true, manual: !!o.manual, sev: o.sev ?? true,
    hail: 0, gust: 0, flashRate: 0, noise: Math.floor(rng() * 1e6),
    deviated: false, warnedSvr: null, warnedTor: null, spsIssued: false, ffwIssued: false,
  };
  s.shape = makeShape(s);
  if (!o.manual) s.maxI *= s.shape.iK; // not every storm reaches severe strength
  if (!o.manual && s.sev && type !== 'stratiform') s.maxI = Math.max(s.maxI, 0.96); // the ones that can, do
  s.noWarn = type === 'stratiform';
  return s;
}

// Each storm gets its own look and strength. Uses its own RNG so it never shifts the main simulation.
export const HOOK_NAMES = ['no hook', 'small hook', 'medium hook', 'large hook'];
function makeShape(s) {
  const r = mulberry32((s.noise ^ 0x9e3779b9) >>> 0);
  const pick = w => { let x = r() * w.reduce((a, b) => a + b), i = 0; for (; i < w.length; i++) { x -= w[i]; if (x <= 0) break; } return i; };
  const sh = {
    style: 'classic', hook: 0, hookScale: 0, skew: r.range(-22, 22),
    coreU: r.range(0.75, 1.45), coreV: r.range(0.65, 1.15),
    ffdLen: r.range(1.3, 3.2), ffdStr: r.range(0.35, 0.85), ffdSide: r.range(0.2, 0.9),
    anvil: r.range(0, 0.6), rfd: r.range(0.15, 0.65), size: r.range(0.8, 1.25),
    mu: -0.75, mv: 0.55, blobs: [], gaps: [],
    iK: r.range(0.7, 1.0),       // strength multiplier
    rotK: r.range(0.5, 1.1),     // how strongly this storm can rotate
    sps: r() < 0.5, ax: 1, ay: 1,
  };
  if (s.type === 'supercell') {
    sh.style = ['classic', 'hp', 'lp'][pick([6, 2, 2])];
    sh.iK = r.range(0.72, 1.0);
    sh.rotK = [0.35, 0.6, 0.85, 1.1][pick([2, 3, 3, 2])] * r.range(0.9, 1.1);
    if (sh.style === 'classic') {
      // classic supercells share one recognisable look: core to the front-left, hook at the rear-right
      Object.assign(sh, { skew: r.range(-6, 6), coreU: r.range(1.0, 1.2), coreV: r.range(0.8, 0.95), ffdLen: r.range(2.0, 2.6), ffdStr: r.range(0.55, 0.72), ffdSide: r.range(0.45, 0.65), anvil: r.range(0.25, 0.4), rfd: r.range(0.15, 0.25), size: r.range(0.95, 1.1) });
      sh.hook = pick([3, 3, 4, 2.5]);   // about 1 in 4 classic supercells has no hook
    } else sh.hook = pick([4, 2.5, 2, 0.6]);
    if (sh.style === 'lp') { sh.ffdStr *= 0.45; sh.anvil *= 0.4; sh.size *= 0.75; sh.hook = Math.min(sh.hook, 2); }
    if (sh.style === 'hp') { sh.size *= 1.25; sh.ffdStr = Math.max(sh.ffdStr, 0.7); sh.rfd = Math.max(sh.rfd, 0.45); }
    sh.hookScale = [0, 0.6, 1.0, 1.5][sh.hook];
    sh.mu = sh.hook ? -r.range(0.9, 1.1) : -r.range(0.45, 0.7); sh.mv = sh.hook ? r.range(0.75, 0.95) : r.range(0.3, 0.5);
    const n = sh.style === 'classic' ? pick([3, 2]) : pick([4, 3, 2]); // trailing flanking-line cells
    for (let i = 0; i < n; i++) sh.blobs.push({ u: -r.range(1.3, 2.4), v: r.range(1.0, 1.9) + i * 0.7, s: r.range(0.3, 0.5), k: r.range(0.4, 0.7) });
  } else if (s.type === 'multicell') {
    sh.style = 'cluster'; sh.iK = r.range(0.55, 0.95); sh.rotK = 0;
    const n = 2 + pick([2, 3, 2]);
    for (let i = 0; i < n; i++) sh.blobs.push({ u: r.range(-1.8, 1.8), v: r.range(-1.8, 1.8), s: r.range(0.45, 0.9), k: r.range(0.6, 1) });
    sh.ffdStr *= 0.6;
  } else if (s.type === 'pulse') {
    sh.style = 'pulse'; sh.iK = Math.pow(r(), 0.8) * 0.65 + 0.3; sh.rotK = 0; sh.sps = r() < 0.2;
    sh.ffdStr *= 0.35; sh.anvil *= 0.3; sh.rfd *= 0.3;
    const n = pick([3, 2, 1]);
    for (let i = 0; i < n; i++) sh.blobs.push({ u: r.range(-1.6, 1.6), v: r.range(-1.6, 1.6), s: r.range(0.4, 0.8), k: r.range(0.4, 0.8) });
  } else if (s.type === 'stratiform') {
    sh.style = 'rain'; sh.iK = r.range(0.45, 0.75); sh.rotK = 0; sh.ax = r.range(1.0, 1.7); sh.ay = r.range(0.5, 0.85); sh.skew = r.range(-35, 35);
  } else {
    sh.style = 'line'; sh.iK = r.range(0.7, 1.0); sh.rotK = r.range(0.3, 0.85);
    const n = pick([2, 3, 2]);
    for (let i = 0; i < n; i++) sh.gaps.push({ v: r.range(-0.8, 0.8), w: r.range(0.04, 0.1), d: r.range(0.4, 0.8) });
  }
  return sh;
}
export function mesoLocal(s) { const sh = s.shape || {}; return [s.R * (sh.mu ?? -0.75), s.R * (sh.mv ?? 0.55)]; }

function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }

// What the outlook allows where the storm is right now. Storms outside the risk areas stay
// sub-severe (no 1"+ hail, no 58+ mph gusts, little rotation); higher risks unlock more.
const lerpTab = (x, tab) => { if (x <= tab[0][0]) return tab[0][1]; for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [x0, y0] = tab[i - 1], [x1, y1] = tab[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); } return tab.at(-1)[1]; };
function envAt(sim, s) {
  const o = sim.outlook;
  if (!o || s.manual) return s.sev ? { i: 1, rot: 1, hail: 9, gust: 200 } : { i: 0.74, rot: 0.05, hail: 0.8, gust: 50 };
  const c = catAt(o, s.lon, s.lat);
  const ph = probAt(o, 'hail', s.lon, s.lat) + (sigAt(o, 'hail', s.lon, s.lat) ? 30 : 0);
  const pw = probAt(o, 'wind', s.lon, s.lat) + (sigAt(o, 'wind', s.lon, s.lat) ? 30 : 0);
  const pt = probAt(o, 'tornado', s.lon, s.lat);
  const e = {
    i: c >= 2 ? 1 : c === 1 ? 0.86 : 0.6,
    rot: c === 0 ? 0.12 : lerpTab(pt, [[0, c >= 2 ? 0.5 : 0.38], [2, 0.72], [5, 0.9], [10, 1]]),
    hail: c === 0 ? 0.75 : lerpTab(ph, [[0, 0.75], [5, 1.3], [15, 2.0], [30, 3.0], [45, 9]]),
    gust: c === 0 ? 50 : lerpTab(pw, [[0, 52], [5, 62], [15, 70], [30, 85], [45, 200]]),
  };
  // most storms are ordinary even on a big day: only "sev" storms can reach warning strength
  if (!s.sev) { e.i = Math.min(e.i, 0.74); e.rot *= 0.42; e.hail = Math.min(e.hail, 0.95); e.gust = Math.min(e.gust, 55); }
  return e;
}
function updateEnv(sim, s) {
  if (s.envAt != null && sim.t - s.envAt < 60) return;
  const e = envAt(sim, s);
  // storms weaken fast once they leave a risk area, strengthen gradually when they enter one
  const k = s.envAt == null ? 1 : e.i < (s.envI ?? e.i) - 0.02 ? 0.45 : 0.15; s.envAt = sim.t;
  s.envI = (s.envI ?? e.i) + (e.i - (s.envI ?? e.i)) * k; s.envRot = (s.envRot ?? e.rot) + (e.rot - (s.envRot ?? e.rot)) * k;
  s.envHail = (s.envHail ?? e.hail) + (e.hail - (s.envHail ?? e.hail)) * k; s.envGust = (s.envGust ?? e.gust) + (e.gust - (s.envGust ?? e.gust)) * k;
}

export function updateStorm(sim, s, dt) {
  const rng = sim.rng; const age = sim.t - s.born; const ph = age / s.life;
  if (ph >= 1) { s.alive = false; s.intensity = 0; return; }
  updateEnv(sim, s);
  const ramp = s.type === 'stratiform' ? 0.08 : s.type === 'pulse' ? 0.3 : 0.18;
  const env = ph < ramp ? smooth(ph / ramp) : ph > 0.72 ? 1 - smooth((ph - 0.72) / 0.28) : 1;
  const wob = 0.9 + 0.1 * Math.sin(age / 900 + s.noise);
  s.intensity = s.maxI * env * wob * s.envI;
  // right-mover deviation for mature supercells
  // (eased in over several minutes: storms turn gradually, they don't snap to a new heading)
  if (s.type === 'supercell' && ph > 0.2 && !s.deviated) { s.deviated = true; s.devDir = s.baseDir + rng.range(12, 28); s.devSpd = s.baseSpd * rng.range(0.78, 0.92); }
  if (s.devDir != null) {
    const d = s.devDir - s.dir, st = 0.35 * (dt / 10);
    if (Math.abs(d) <= st) { s.dir = s.devDir; s.spd = s.devSpd; s.devDir = null; } else { s.dir += Math.sign(d) * st; s.spd += (s.devSpd - s.spd) * 0.03 * (dt / 10); }
  }
  s.dir += rng.normal() * (s.type === 'line' ? 0.05 : 0.15);
  // squall-line members: each runs a little faster or slower, so the line slowly bows and waves
  const mi = s.spd * s.spdK * dt / 3600;
  [s.lon, s.lat] = offsetMiles(s.lon, s.lat, mi * Math.sin(s.dir * DEG), mi * Math.cos(s.dir * DEG));
  // mesocyclone strength (varies per storm: many supercells only rotate weakly)
  if (s.type === 'supercell' || (s.type === 'line' && s.tp > 0.25)) {
    const cap = s.type === 'line' ? 0.75 : 1;
    let target = ph > 0.15 && ph < 0.85 ? clamp((0.34 + s.tp * 0.86) * s.shape.rotK, 0, cap) * env * s.envRot : 0.1 * env;
    if (sim.t < s.cooldown) target *= 0.55;
    s.meso += (target + rng.normal() * 0.1 - s.meso) * 0.03 * (dt / 10);
    s.meso = clamp(s.meso, 0, 1);
  } else s.meso = Math.max(0, s.meso - 0.01);
  const I = s.intensity;
  s.hail = s.type === 'stratiform' ? 0 : s.type === 'line' ? clamp(0.25 + I * I * 1.3, 0, 1.75) : s.type === 'pulse' ? clamp(0.2 + I * I * 1.6, 0, 2) : clamp(0.25 + I * I * 2.4 + s.meso * 1.0, 0, 4.5);
  s.gust = s.type === 'stratiform' ? 20 : Math.round(35 + I * (s.type === 'line' ? 40 + s.bow * 25 : 30) + s.meso * 8);
  s.hail = Math.min(s.hail, s.envHail); s.gust = Math.min(s.gust, Math.round(s.envGust));
  s.flashRate = s.type === 'stratiform' ? 0 : I * I * (s.type === 'line' ? 90 : s.type === 'pulse' ? 50 : 140) * (0.8 + 0.2 * Math.sin(age / 400 + s.noise));
  if (!s.history.length || sim.t - s.history.at(-1)[0] >= 120) s.history.push([sim.t, +s.lon.toFixed(4), +s.lat.toFixed(4)]);
}

// Local frame helpers: u = along motion (mi), v = right of motion (mi)
export function frame(s) {
  return { c: Math.cos(s.dir * DEG), sn: Math.sin(s.dir * DEG), mpl: miPerDegLon(s.lat) };
}
export function toLocal(s, f, lon, lat) {
  const dx = (lon - s.lon) * f.mpl, dy = (lat - s.lat) * 69.05;
  return [dx * f.sn + dy * f.c, dx * f.c - dy * f.sn];
}
export function fromLocal(s, u, v) {
  const sn = Math.sin(s.dir * DEG), c = Math.cos(s.dir * DEG);
  return offsetMiles(s.lon, s.lat, u * sn + v * c, u * c - v * sn);
}
export function mesoPos(sim, s) {
  if (s.tornadoId) { const t = sim.tornadoById.get(s.tornadoId); if (t && t.active) return [t.lon, t.lat]; }
  return fromLocal(s, ...mesoLocal(s));
}
export function stormCategory(s) {
  if (s.type === 'stratiform') return 'rain';
  if (s.tornadoId) return 'tornadic';
  if (s.meso > 0.55) return 'rotating';
  if (s.intensity > 0.8 || s.hail >= 1 || s.gust >= 58) return 'severe';
  if (s.intensity > 0.45) return 'strong';
  return 'weak';
}
export function maxDbz(s) { return Math.round(s.type === 'stratiform' ? 18 + s.intensity * 20 : 30 + s.intensity * (s.type === 'line' ? 32 : 42) + s.meso * 4); }
