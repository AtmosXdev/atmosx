// SPC-style severe weather outlook: generation from a scenario, point queries, text.
import { mulberry32, offsetMiles, DEG, chaikin, pointInPoly, polyBBox, fbm } from '../util/core.js';
import { GEO } from '../geo/geodata.js';
import { RISK_NAMES } from './scenario.js';

export const PROB_LEVELS = {
  tornado: [2, 5, 10, 15, 30, 45, 60],
  wind: [5, 15, 30, 45, 60, 75, 90],
  hail: [5, 15, 30, 45, 60],
};
export const PROB_COLORS = {
  tornado: { 2: '#7fc57f', 5: '#c3a393', 10: '#ffe17f', 15: '#ec8080', 30: '#ff7fff', 45: '#c895f5', 60: '#104e8b' },
  wind: { 5: '#c3a393', 15: '#ffe17f', 30: '#ec8080', 45: '#ff7fff', 60: '#c895f5', 75: '#5a7fd6', 90: '#104e8b' },
  hail: { 5: '#c3a393', 15: '#ffe17f', 30: '#ec8080', 45: '#ff7fff', 60: '#c895f5' },
};
export const TSTM_COLOR = '#c1e9c1';
export const CAT_COLORS = { 0: TSTM_COLOR, 1: '#7fc57f', 2: '#f6f67f', 3: '#e6c27f', 4: '#e67f7f', 5: '#ff7fff' };
export const CAT_SHORT = { 0: 'TSTM', 1: 'MRGL', 2: 'SLGT', 3: 'ENH', 4: 'MDT', 5: 'HIGH' };

// along/across semi-axes in miles by categorical level
const CAT_SIZE = { 1: [560, 250], 2: [430, 185], 3: [320, 135], 4: [220, 95], 5: [150, 70] };

export function blob(rng, lon, lat, along, across, axisDeg, wob = 0.14, n = 40) {
  const ring = []; const s = Math.floor(rng() * 1e6);
  const ca = Math.cos(axisDeg * DEG), sa = Math.sin(axisDeg * DEG);
  for (let i = 0; i < n; i++) {
    const th = i / n * Math.PI * 2;
    const k = 1 + wob * (fbm(Math.cos(th) * 1.4 + 5, Math.sin(th) * 1.4 + 5, s, 2) - 0.5) * 2;
    const u = Math.cos(th) * along * k, v = Math.sin(th) * across * k;
    // u along axis (bearing axisDeg), v perpendicular
    const dx = u * sa + v * ca, dy = u * ca - v * sa;
    ring.push(offsetMiles(lon, lat, dx, dy).map(x => Math.round(x * 1000) / 1000));
  }
  return chaikin(ring, 1).map(p => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000]);
}

export function generateOutlook(sc) {
  const rng = mulberry32(sc.seed ^ 0x5eed);
  const { lon, lat } = sc.region; const risk = sc.risk;
  const axis = (sc.motion.dir - 20 + rng.range(-12, 12) + 360) % 360; // risk areas elongate roughly along storm motion
  const qlcs = /QLCS/.test(sc.setup);
  const categorical = [];
  let cLon = lon, cLat = lat;
  for (let lv = 1; lv <= risk; lv++) {
    const [a, b] = CAT_SIZE[lv];
    const sh = (risk - lv) * 0.02;
    categorical.push({ level: lv, ring: blob(rng, cLon, cLat, a * (qlcs ? 1.15 : 1), b, axis) });
    [cLon, cLat] = offsetMiles(cLon, cLat, rng.range(-25, 25), rng.range(-20, 20) + sh);
  }
  // general thunderstorms (TSTM): a broad area around the risk, plus a few separate patches elsewhere
  const tstm = [{ ring: blob(rng, lon + rng.range(-0.5, 0.5), lat + rng.range(-0.4, 0.4), CAT_SIZE[1][0] * 1.35, CAT_SIZE[1][1] * 1.7, axis, 0.2) }];
  const extra = rng.int(1, 3);
  for (let i = 0; i < extra; i++) {
    const [ex, ey] = offsetMiles(lon, lat, rng.range(-650, 650), rng.range(-420, 380));
    tstm.push({ ring: blob(rng, ex, ey, rng.range(110, 260), rng.range(70, 150), rng.range(0, 180), 0.25) });
  }
  // probability contours are nested with sizes keyed to categories
  const torLv = { 1: [2], 2: [2, 5], 3: [2, 5, 10], 4: [2, 5, 10, 15], 5: [2, 5, 10, 15, 30] }[risk];
  if (risk === 5 && rng() < 0.35) torLv.push(45);
  const windLv = qlcs ? { 1: [5], 2: [5, 15], 3: [5, 15, 30], 4: [5, 15, 30, 45], 5: [5, 15, 30, 45, 60] }[risk] : { 1: [5], 2: [5, 15], 3: [5, 15], 4: [5, 15, 30], 5: [5, 15, 30] }[risk];
  const hailLv = qlcs ? { 1: [5], 2: [5], 3: [5, 15], 4: [5, 15], 5: [5, 15, 30] }[risk] : { 1: [5], 2: [5, 15], 3: [5, 15, 30], 4: [5, 15, 30], 5: [5, 15, 30, 45] }[risk];
  const mk = (levels, scale) => levels.map((p, i) => {
    const lv = Math.min(5, i + 1); const [a, b] = CAT_SIZE[lv];
    return { p, ring: blob(rng, lon + rng.range(-0.3, 0.3), lat + rng.range(-0.25, 0.25), a * scale * rng.range(0.92, 1.06), b * scale * rng.range(0.9, 1.08), axis + rng.range(-8, 8)) };
  });
  const tornado = mk(torLv, qlcs ? 0.85 : 0.95), wind = mk(windLv, qlcs ? 1.05 : 0.95), hail = mk(hailLv, 0.9);
  const sigLevel = risk >= 5 ? 2 : risk >= 4 ? (rng() < 0.6 ? 2 : 1) : risk >= 3 && rng() < 0.6 ? 1 : 0;
  const sig = { tornado: [], wind: [], hail: [] };
  if (sigLevel) sig.tornado.push({ level: sigLevel, ring: blob(rng, lon, lat, CAT_SIZE[Math.min(5, risk)][0] * 1.15, CAT_SIZE[Math.min(5, risk)][1] * 1.2, axis) });
  if (qlcs && risk >= 3) sig.wind.push({ level: 1, ring: blob(rng, lon, lat, CAT_SIZE[3][0], CAT_SIZE[3][1], axis) });
  if (!qlcs && risk >= 3) sig.hail.push({ level: 1, ring: blob(rng, lon, lat, CAT_SIZE[3][0], CAT_SIZE[3][1], axis) });

  const o = {
    date: sc.date, valid: '1200Z–1200Z', risk, setup: sc.setup, sigLevel,
    timing: '', discussion: '',
    categorical, tstm, tornado, wind, hail, sig,
    forecaster: sc.forecaster || { name: `Agent ${rng.int(1, 12)}`, experience: rng.pick(['Veteran', 'Senior', 'Pattern Climatologist', 'Lead']), office: '' },
  };
  o.timing = timingText(sc);
  o.discussion = discussionText(o, sc);
  return o;
}

function hhmm(start, addMin) {
  const [h, m] = start.split(':').map(Number); let t = h * 60 + m + addMin; t = ((t % 1440) + 1440) % 1440;
  let hh = Math.floor(t / 60); const mm = t % 60; const ap = hh >= 12 ? 'PM' : 'AM'; hh = hh % 12 || 12;
  return `${hh}:${String(mm).padStart(2, '0')} ${ap}`;
}
function timingText(sc) { return `${hhmm(sc.start, 30)} – ${hhmm(sc.start, sc.durationH * 60 - 60)}`; }

export function biggestCitiesIn(ring, n = 3) {
  return GEO.cities.filter(c => !c.ca && pointInPoly(c.lon, c.lat, ring)).sort((a, b) => a.tier - b.tier).slice(0, n).map(c => `${c.name}, ${c.st}`);
}

export function discussionText(o, sc) {
  const top = o.categorical.at(-1);
  const cities = top ? biggestCitiesIn(top.ring) : [];
  const states = [...new Set(GEO.countyList.filter(c => top && pointInPoly(c.lon, c.lat, top.ring)).map(c => c.st))].slice(0, 3);
  const name = RISK_NAMES[o.risk];
  const setupLine = {
    'Discrete supercells': 'Discrete supercells are expected to form along a sharpening surface boundary and move into a moist, strongly sheared warm sector.',
    'Dryline': 'Storms should fire along the dryline by early afternoon, then race northeast into a deep moisture plume with strong low-level shear.',
    'Warm front / triple point': 'Storms riding the warm front and triple point will have access to strongly backed surface winds and very large low-level shear.',
    'QLCS / derecho': 'A fast-moving squall line will organise along the cold front, with bowing segments and embedded circulations.',
    'Cold-season QLCS + embedded supercells': 'A high-shear, modest-instability setup with a broken line and embedded supercells moving quickly northeast.',
  }[o.setup];
  const threat = o.risk >= 5 ? 'Main threat: several strong to violent, long-track tornadoes.' : o.risk >= 4 ? 'Main threat: strong tornadoes, very large hail and damaging winds.' : o.risk >= 3 ? 'Main threat: a few tornadoes, some strong, plus large hail and damaging gusts.' : o.risk >= 2 ? 'Main threat: isolated tornadoes, hail and damaging winds.' : 'Main threat: an isolated severe storm or two.';
  return [
    `${name} risk${states.length ? ' over ' + states.join(', ') : ''}. ${setupLine}`,
    `First storms near ${hhmm(sc.start, 30)}, peaking ${hhmm(sc.start, 120)} to ${hhmm(sc.start, sc.durationH * 60 - 90)} ${''}local time.`,
    threat,
    cities.length ? `Biggest cities in the ${name} area: ${cities.join(', ').replace(/, ([^,]+, [A-Z]{2})$/, ' and $1')}.` : '',
  ].filter(Boolean).join('\n\n');
}

// ---- queries ----
const inside = (ring, lon, lat) => { const b = ring._bb || (ring._bb = polyBBox(ring)); return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3] && pointInPoly(lon, lat, ring); };
export function catAt(o, lon, lat) { let lv = 0; for (const c of o.categorical) if (c.level > lv && inside(c.ring, lon, lat)) lv = c.level; return lv; }
export function probAt(o, kind, lon, lat) { let p = 0; for (const c of o[kind] || []) if (c.p > p && inside(c.ring, lon, lat)) p = c.p; return p; }
export function sigAt(o, kind, lon, lat) { let s = 0; for (const c of o.sig?.[kind] || []) if (inside(c.ring, lon, lat)) s = Math.max(s, c.level); return s; }
export function inTstm(o, lon, lat) { return (o.tstm || []).some(c => inside(c.ring, lon, lat)) || catAt(o, lon, lat) > 0; }
export function outlookRisk(o) { return o.categorical.reduce((m, c) => Math.max(m, c.level), 0); }
export function outlookBBox(o) {
  const all = o.categorical.flatMap(c => c.ring); if (!all.length) return null; return polyBBox(all);
}
export function chasersInRisk(o, seed) {
  const r = outlookRisk(o); const rng = mulberry32(seed ^ 0xc4a5);
  return Math.round([0, 6, 18, 45, 140, 380][r] * rng.range(0.8, 1.25));
}

// Ready-made nested risk area centred on a point (used by the outlook editor's "Place" tool)
export function stampAreas(kind, level, lon, lat, axisDeg, scale, seed) {
  const rng = mulberry32(seed >>> 0); const out = [];
  if (kind === 'tstm') return [{ ring: blob(rng, lon, lat, 220 * scale, 130 * scale, axisDeg, 0.22) }];
  if (kind === 'categorical') {
    for (let lv = 1; lv <= level; lv++) { const [a, b] = CAT_SIZE[lv]; out.push({ level: lv, ring: blob(rng, lon, lat, a * scale * 0.7, b * scale * 0.7, axisDeg) }); }
  } else {
    const levels = PROB_LEVELS[kind].filter(p => p <= level);
    levels.forEach((p, i) => { const [a, b] = CAT_SIZE[Math.min(5, i + 1)]; out.push({ p, ring: blob(rng, lon, lat, a * scale * 0.7, b * scale * 0.7, axisDeg) }); });
  }
  return out;
}
