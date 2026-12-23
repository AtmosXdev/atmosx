// Season mode engine: a connected, day-by-day severe weather season (all fictional / simulated).
//
// How the weather is made:
//  1. From the season's seed, the whole season's *weather pattern* is planned up front as a list of
//     storm systems. Each system lives 1–5 days: it forms in the Plains (where depends on the month), moves
//     east/north-east (or south-east in summer north-west flow), strengthens to a peak and then weakens.
//     Active stretches (several systems back to back) alternate with quiet stretches.
//  2. A day's outlook is built from whichever systems are alive that day, at that day's position and
//     strength, so outlooks shift, grow, shrink and change level smoothly from one day to the next.
//  3. Once a day's outlook has been made it is stored in the season save and never re-made, so reopening
//     a season always shows the same outlooks.
import { mulberry32, clamp, hashString } from '../util/core.js';
import { outlookFromSystems } from './outlookgen.js';
import { discussionText, timingText } from './outlook.js';
import { makeScenario, RISK_NAMES } from './scenario.js';
import { GEO, countyAt } from '../geo/geodata.js';
import { dmgEF } from './tornadoes.js';
import { wkey } from './warnings.js';

// ---------- calendar ----------
export const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const fmtDay = (iso, long = false) => { const d = new Date(iso + 'T12:00:00Z'); return `${long ? WD[d.getUTCDay()] + ', ' : ''}${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${long ? ', ' + d.getUTCFullYear() : ''}`; };
const monthOf = iso => +iso.slice(5, 7);
const dayOfYear = iso => daysBetween(iso.slice(0, 4) + '-01-01', iso);

// ---------- climatology (where and how active, by time of year) ----------
// smooth curves over day-of-year so the season drifts north and changes character gradually
const interp = (tab, x) => { for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [x0, y0] = tab[i - 1], [x1, y1] = tab[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); } return tab.at(-1)[1]; };
const LAT_BY_DOY = [[0, 32], [45, 32.5], [75, 33.5], [105, 35.5], [135, 38], [165, 41.5], [195, 43.5], [230, 43], [265, 39.5], [295, 36.5], [325, 34], [366, 32]];
const ACT_BY_DOY = [[0, 0.3], [45, 0.38], [75, 0.62], [105, 0.92], [135, 1], [165, 0.85], [195, 0.55], [230, 0.45], [265, 0.38], [295, 0.5], [325, 0.42], [366, 0.3]];
const COLD = doy => doy < 60 || doy > 315;                 // cold season: fast, high-shear, low-instability systems
const SUMMER = doy => doy > 165 && doy < 255;               // north-west flow, MCS / derecho season

// ---------- the season's weather pattern ----------
export function planPattern(season) {
  const rng = mulberry32((season.seed ^ 0x51a5e) >>> 0);
  const N = season.n, systems = [];
  let d = 0, regime = 'active', left = rng.int(3, 8), nextTrough = rng.int(0, 2);
  while (d < N) {
    const iso = addDays(season.start, d), doy = dayOfYear(iso), act = interp(ACT_BY_DOY, doy);
    if (--left < 0) {                                           // switch between active and quiet stretches
      regime = regime === 'active' ? 'quiet' : 'active';
      left = regime === 'active' ? Math.round(rng.range(5, 13) * (0.3 + act * 0.95)) : Math.round(rng.range(2, 7) * (2.3 - act * 1.6));   // quiet winters, busy springs
      if (regime === 'active') nextTrough = d;
    }
    if (regime === 'active' && d >= nextTrough) {
      // the next system comes out of the West as the last one is moving off (at most one day of overlap)
      const sy = makeSystem(rng, season, d, true, act); systems.push(sy);
      nextTrough = d + Math.max(2, sy.days.length - (rng() < 0.55 ? 1 : 0)) + (rng() < 0.25 ? 1 : 0);
    } else if (regime === 'quiet' && d >= nextTrough && rng() < 0.2 + act * 0.22) {
      const sy = makeSystem(rng, season, d, false, act); systems.push(sy);   // weak, short-lived system in a quiet spell
      nextTrough = d + sy.days.length;
    }
    // now and then a separate, smaller area elsewhere on an active day
    if (regime === 'active' && rng() < 0.16) systems.push(makeSecondary(rng, season, d, act));
    d++;
  }
  return systems;
}

const pickW = (rng, items) => { let t = items.reduce((a, x) => a + x[1], 0), r = rng() * t; for (const [v, w] of items) { if ((r -= w) <= 0) return v; } return items.at(-1)[0]; };

function makeSystem(rng, season, d0, active, act) {
  const iso = addDays(season.start, d0), doy = dayOfYear(iso);
  const cold = COLD(doy), summer = SUMMER(doy) && rng() < 0.6;
  const lat0 = interp(LAT_BY_DOY, doy) + rng.range(-2.5, 2.5) + (summer ? 3 : 0);
  const lon0 = summer ? rng.range(-101, -96) : cold ? rng.range(-97, -92) : rng.range(-101.5, -96.5);
  const D = active ? pickW(rng, [[2, 3], [3, 4], [4, 3], [5, 1]]) : pickW(rng, [[1, 3], [2, 2]]);
  // how strong it gets at its peak (category units: 1 Marginal … 5 High)
  const strength = active
    ? pickW(rng, [[1.7, 1.6], [2.5, 3], [3.4, 2.8 * act + 0.5], [4.3, 1.4 * act], [5.25, 0.45 * act * act]])
    : pickW(rng, [[0.4, 1.5], [1.4, 3], [2.3, 1.4], [3.2, 0.3]]);
  let maxCat = clamp((strength + rng.range(-0.25, 0.35)) * (0.68 + 0.32 * act), 0.3, 5.7);   // off-season systems are weaker
  const peakDay = D <= 2 ? 0 : rng.int(0, Math.min(2, D - 2));
  const dlon = summer ? rng.range(3.8, 5.8) : cold ? rng.range(6.5, 9) : rng.range(4.8, 7.5);
  const dlat = summer ? rng.range(-1.8, -0.6) : rng.range(-0.6, 1.7);
  const spd = summer ? rng.range(32, 42) : cold ? rng.range(45, 58) : rng.range(34, 50);
  // storm motion differs day to day: northeast is most common, then east, north-northeast and sometimes
  // southeast (northwest-flow days, mostly in summer)
  const dir = summer
    ? pickW(rng, [[() => rng.range(110, 145), 3.5], [() => rng.range(40, 70), 4], [() => rng.range(70, 100), 1.6], [() => rng.range(15, 40), 0.9]])()
    : pickW(rng, [[() => rng.range(40, 70), 6.2], [() => rng.range(70, 100), 1.8], [() => rng.range(15, 40), 1.1], [() => rng.range(100, 135), 0.7]])();
  // hazard character of this system (some are tornado-heavy, some mainly hail or wind)
  const flavor = summer ? 'wind' : cold ? 'cold' : pickW(rng, [['tornado', 5], ['mixed', 3.2], ['hail', 1.5], ['wind', 1]]);
  // hail-driven systems top out around Enhanced; Moderate and High days are tornado or wind events
  if (flavor === 'hail') maxCat = Math.min(maxCat, rng.range(2.6, 3.5));
  const sys = { id: `S${d0}-${rng.int(100, 999)}`, start: d0, days: [], flavor, summer, cold };
  let lon = lon0, lat = lat0;
  for (let k = 0; k < D; k++) {
    const dist = Math.abs(k - peakDay);
    let cat = maxCat - dist * rng.range(0.7, 1.45) - (k > peakDay ? 0.2 : 0);
    if (lon > -84 && !cold) cat -= 0.6;                          // weaker once past the Appalachians
    if (k === D - 1 && D > 1) cat = Math.min(cat, rng.range(1.1, 2.3));
    // storm mode drifts from supercells early to lines later
    const lineDay = summer || cold || (k > peakDay && rng() < 0.6) || (flavor === 'wind' && rng() < 0.7);
    const setup = cold ? 'Cold-season QLCS + embedded supercells' : lineDay ? 'QLCS / derecho'
      : k === 0 ? pickW(rng, [['Dryline', 3], ['Discrete supercells', 3], ['Warm front / triple point', 1.5]]) : pickW(rng, [['Discrete supercells', 3], ['Warm front / triple point', 2], ['Dryline', 1]]);
    let mix = lineDay ? [summer ? 0.52 : 0.76, 1.15, 0.6] : [1.08, 0.8, 0.98];
    if (flavor === 'tornado') mix = lineDay ? [0.92, 1.1, 0.55] : [1.18, 0.75, 0.88];
    if (flavor === 'hail') mix = lineDay ? [0.45, 0.95, 1.0] : [0.68, 0.75, 1.15];
    if (flavor === 'wind') mix = [0.55, 1.15, 0.7];
    if (cold) mix = [0.9, 1.0, 0.5];
    const len = (lineDay ? rng.range(420, 560) : rng.range(330, 460)) * (cat < 2 ? 1.1 : 1);
    sys.days.push({
      lon: +lon.toFixed(2), lat: +clamp(lat, 27.5, 48.5).toFixed(2), cat: +cat.toFixed(2), setup, mix,
      axis: summer ? rng.range(110, 145) : lineDay ? rng.range(18, 40) : rng.range(32, 58),
      len: Math.round(len), wid: Math.round(len * (lineDay ? rng.range(0.3, 0.38) : rng.range(0.38, 0.47))),
      dir: Math.round(dir + rng.range(-8, 8)), spd: Math.round(spd + rng.range(-4, 4)), seed: rng.int(1, 9000),
      sigTor: !lineDay && mix[0] >= 0.95 && cat >= 3.6 ? (cat >= 4.6 ? 2 : 1) : 0,
      sigWind: lineDay && cat >= 3.3 ? 1 : 0, sigHail: mix[2] >= 1 && cat >= 3 ? 1 : 0,
    });
    // move on to tomorrow's position (slows a little as the system matures)
    lon += dlon * (1 - k * 0.06) + rng.range(-0.8, 0.8); lat += dlat + rng.range(-0.5, 0.5);
    if (lon > -76) break;                                        // moved off the East Coast
  }
  return sys;
}
function makeSecondary(rng, season, d0, act) {
  const iso = addDays(season.start, d0), doy = dayOfYear(iso);
  const where = pickW(rng, [[[-102, 41 + (doy > 140 ? 3 : 0)], 3], [[-84, 32], 2], [[-80, 38.5], 1.2], [[-89, 44.5], 1.4]]);
  const cat = pickW(rng, [[1.3, 3], [2.3, 1.6 * act]]);
  return { id: `X${d0}-${rng.int(100, 999)}`, start: d0, flavor: 'hail', days: [{
    lon: where[0] + rng.range(-2, 2), lat: where[1] + rng.range(-1.5, 1.5), cat, setup: 'Discrete supercells', mix: [0.45, 0.85, 1.1],
    axis: rng.range(20, 70), len: rng.range(220, 320), wid: rng.range(110, 150), dir: rng.range(60, 120), spd: rng.range(25, 38), seed: rng.int(1, 9000), sigTor: 0, sigWind: 0, sigHail: 0 }] };
}

// systems (with their state) alive on day index d
export function systemsOn(pattern, d) {
  const out = [];
  for (const s of pattern) { const k = d - s.start; if (k >= 0 && k < s.days.length) out.push({ sys: s, k, day: s.days[k] }); }
  return out;
}
// general-thunder only areas that show up by time of year (Florida sea breeze, desert monsoon, High Plains)
function backgroundTstm(rng, iso) {
  const doy = dayOfYear(iso), out = [];
  const add = (lon, lat, len, wid, p) => { if (rng() < p) out.push({ lon: lon + rng.range(-1, 1), lat: lat + rng.range(-0.8, 0.8), axis: rng.range(0, 180), len, wid, peak: 0, tor: 0, wind: 0, hail: 0, tstm: rng.range(0.8, 1.05), seed: rng.int(1, 9000) }); };
  add(-81.6, 28.2, 210, 110, doy > 120 && doy < 280 ? 0.75 : 0.15);      // Florida
  add(-91, 30.6, 260, 90, doy > 140 && doy < 260 ? 0.5 : 0.1);           // Gulf coast
  add(-109.5, 33.5, 260, 170, doy > 180 && doy < 255 ? 0.75 : 0.05);     // monsoon
  add(-105.5, 39.5, 240, 140, doy > 130 && doy < 250 ? 0.45 : 0.08);     // Rockies / High Plains
  add(-97.5, 32.5, 300, 150, doy > 60 && doy < 170 ? 0.3 : 0.06);       // Southern Plains moisture return
  return out;
}

// ---------- one day ----------
const ringArea = r => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); };
export function generateDay(season, pattern, d) {
  const iso = addDays(season.start, d);
  const rng = mulberry32((season.seed * 977 + d * 7919) >>> 0);
  const alive = systemsOn(pattern, d);
  const sysList = [];
  for (const { day } of alive) {
    if (day.cat < 0.55) { sysList.push({ ...day, peak: 0, tor: 0, wind: 0, hail: 0, tstm: 1 }); continue; }
    const mx = Math.max(...day.mix);
    sysList.push({ lon: day.lon, lat: day.lat, axis: day.axis, len: day.len, wid: day.wid, tor: day.mix[0], wind: day.mix[1], hail: day.mix[2],
      peak: (Math.min(day.cat, 5.7) + 0.1) / (mx * 0.97), tstm: 1, seed: day.seed, sigTor: day.sigTor, sigWind: day.sigWind, sigHail: day.sigHail });
  }
  const g = outlookFromSystems([...sysList, ...backgroundTstm(rng, iso)], season.seed + d);
  // the day's main system decides storm motion and setup
  const main = alive.filter(a => a.day.cat >= 0.55).sort((a, b) => b.day.cat - a.day.cat)[0];
  const top = g.categorical.filter(c => c.level === g.risk).sort((a, b) => ringArea(b.ring) - ringArea(a.ring))[0];
  const center = top ? ringCenter(top.ring) : main ? [main.day.lon, main.day.lat] : [-96, 36];
  const zone = center[0] > -85.5 ? 'Eastern' : center[0] < -103 ? 'Mountain' : 'Central';
  const setup = main ? main.day.setup : 'Discrete supercells';
  const day = {
    i: d, date: iso, risk: g.risk, setup, zone, region: { lon: +center[0].toFixed(2), lat: +center[1].toFixed(2) },
    motion: main ? { dir: main.day.dir, spd: main.day.spd } : { dir: 60, spd: 30 },
    note: patternNote(alive, d), area: '', ol: null, played: false, res: null,
  };
  const o = { date: iso, valid: '1200Z–1200Z', risk: g.risk, setup, sigLevel: g.sigLevel, timing: '', discussion: '',
    categorical: g.categorical, tstm: g.tstm, tornado: g.tornado, wind: g.wind, hail: g.hail, sig: g.sig,
    forecaster: { name: `Agent ${rng.int(1, 12)}`, experience: rng.pick(['Veteran', 'Senior', 'Pattern Climatologist', 'Lead', 'Forecaster']), office: '' } };
  const sc = dayScenarioBase(season, day);
  o.timing = timingText(sc);
  o.discussion = g.risk ? `${day.note}\n\n${discussionText(o, sc)}` : `${day.note}\n\nNo severe thunderstorms are expected. ${g.tstm.length ? 'Ordinary thunderstorms are possible in the general thunder (TSTM) areas.' : 'Dry and stable conditions over most of the country.'}`;
  day.area = areaName(o);
  day.ol = packOutlook(o);
  return day;
}
const ringCenter = r => { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return [x / r.length, y / r.length]; };
function areaName(o) {
  const top = o.categorical.filter(c => c.level === o.risk).sort((a, b) => ringArea(b.ring) - ringArea(a.ring))[0];
  if (!top) return '';
  const by = {};
  const b = top.ring.reduce((m, p) => [Math.min(m[0], p[0]), Math.min(m[1], p[1]), Math.max(m[2], p[0]), Math.max(m[3], p[1])], [1e9, 1e9, -1e9, -1e9]);
  for (const c of GEO.countyList) if (c.lon >= b[0] && c.lon <= b[2] && c.lat >= b[1] && c.lat <= b[3] && inRing(c.lon, c.lat, top.ring)) by[c.st] = (by[c.st] || 0) + 1;
  return Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]).join(', ');
}
function inRing(x, y, r) { let o = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) o = !o; } return o; }

function patternNote(alive, d) {
  const main = alive.filter(a => a.day.cat >= 0.55).sort((a, b) => b.day.cat - a.day.cat)[0];
  if (!main) return 'Quiet pattern: high pressure keeps severe storms away today.';
  const { sys, k, day } = main; const n = sys.days.length;
  if (sys.id[0] === 'X') return 'A small, separate area of storms is possible away from the main weather pattern; hail is the main threat.';
  const prev = k > 0 ? sys.days[k - 1].cat : null, next = k < n - 1 ? sys.days[k + 1].cat : null;
  const trend = prev == null ? 'A new storm system moves out of the Rockies into the Plains.' : day.cat > prev + 0.4 ? 'The storm system strengthens as it moves east.' : day.cat < prev - 0.4 ? 'The storm system weakens as it moves east.' : 'The storm system continues east with similar strength.';
  const mode = /QLCS/.test(day.setup) ? 'Storms should grow into lines and bowing segments.' : 'Discrete supercells are the main storm type.';
  const kind = sys.summer ? 'North-west flow aloft brings clusters of storms rolling south-east.' : sys.cold ? 'A strong cold-season system with very strong winds aloft.' : '';
  return `${kind ? kind + ' ' : ''}${trend} ${mode} (Day ${k + 1} of ${n} for this system${next != null ? (next > day.cat + 0.4 ? '; expected to strengthen tomorrow' : next < day.cat - 0.4 ? '; expected to weaken tomorrow' : '') : '; last day before it moves out'}.)`;
}

// ---------- compact storage of outlooks ----------
const Q = 100;
const packRing = r => { const out = []; let px = 0, py = 0; r.forEach(([x, y], i) => { const a = Math.round(x * Q), b = Math.round(y * Q); out.push(i ? a - px : a, i ? b - py : b); px = a; py = b; }); return out; };
const unpackRing = a => { const r = []; let x = 0, y = 0; for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; r.push([x / Q, y / Q]); } return r; };
export function packOutlook(o) {
  const L = arr => (arr || []).map(c => [c.level ?? c.p ?? 0, packRing(c.ring)]);
  return { ...o, categorical: L(o.categorical), tstm: L(o.tstm), tornado: L(o.tornado), wind: L(o.wind), hail: L(o.hail), sig: { tornado: L(o.sig.tornado), wind: L(o.sig.wind), hail: L(o.sig.hail) }, packed: 1 };
}
export function unpackOutlook(p) {
  if (!p?.packed) return p;
  const C = (arr, key) => arr.map(([v, r]) => key === 'level' ? { level: v, ring: unpackRing(r) } : key === 'p' ? { p: v, ring: unpackRing(r) } : { ring: unpackRing(r) });
  const o = { ...p, categorical: C(p.categorical, 'level'), tstm: C(p.tstm, ''), tornado: C(p.tornado, 'p'), wind: C(p.wind, 'p'), hail: C(p.hail, 'p'),
    sig: { tornado: C(p.sig.tornado, 'level'), wind: C(p.sig.wind, 'level'), hail: C(p.sig.hail, 'level') } };
  delete o.packed; return o;
}

// ---------- season object ----------
export function newSeason({ name, start, n, seed }) {
  const s = { v: 1, id: 'season-' + Date.now().toString(36), name: name || `Season ${start.slice(0, 4)}`, seed: Number.isFinite(+seed) && seed !== '' ? (+seed >>> 0) : hashString(String(seed || Date.now())),
    start, n: clamp(Math.round(n) || 60, 7, 366), cur: 0, curT: 0, days: [], created: new Date().toISOString(), finished: false };
  return s;
}
export const seasonEnd = s => addDays(s.start, s.n - 1);
let patternCache = { key: null, pattern: null };
export function patternFor(s) { const k = s.seed + ':' + s.start + ':' + s.n; if (patternCache.key !== k) patternCache = { key: k, pattern: planPattern(s) }; return patternCache.pattern; }
// make sure every day up to and including d has its outlook (made once, then kept)
export function ensureDay(s, d) {
  for (let i = s.days.length; i <= Math.min(d, s.n - 1); i++) s.days.push(generateDay(s, patternFor(s), i));
  return s.days[d];
}

// scenario for one day of the season (seed and outlook fixed, so a day plays out the same every time)
function dayScenarioBase(s, day) {
  return { name: `${s.name} · ${fmtDay(day.date, true)}`, seed: (s.seed * 31 + day.i * 7919 + 17) >>> 0, date: day.date,
    start: '00:00', zone: day.zone, durationH: 24, region: day.region, setup: day.setup,
    risk: Math.max(1, day.risk), motion: day.motion, stormScale: 1, autoWarn: true, background: 'auto' };
}
export function dayScenario(s, d) {
  const day = ensureDay(s, d);
  return makeScenario({ ...dayScenarioBase(s, day), outlook: unpackOutlook(day.ol), season: { id: s.id, day: d }, carry: day.carry || null });
}

// ---------- results of a finished day ----------
export function recordDay(s, d, sim) {
  const day = s.days[d]; const st = {};
  const stateAt = (lon, lat) => countyAt(lon, lat)?.st || null;
  const bump = (lon, lat) => { const k = stateAt(lon, lat); if (k) st[k] = (st[k] || 0) + 1; };
  const tors = sim.tornadoes.map(t => {
    const ef = t.survey?.ef ?? dmgEF(t); const a = t.track[0], b = t.track.at(-1);
    bump(a[0], a[1]);
    // the path itself (thinned to at most ~30 points) so the season history can draw it
    const step = Math.max(1, Math.ceil(t.track.length / 30)), path = [];
    for (let i = 0; i < t.track.length; i += step) path.push([+t.track[i][0].toFixed(3), +t.track[i][1].toFixed(3)]);
    path.push([+b[0].toFixed(3), +b[1].toFixed(3)]);
    return [ef, +a[0].toFixed(2), +a[1].toFixed(2), +b[0].toFixed(2), +b[1].toFixed(2), Math.round(t.pathMi || 0), path, Math.round(t.maxWidth || 0)];
  });
  const reps = sim.reports.map(r => { bump(r.lon, r.lat); return [r.type === 'hail' ? 2 : 1, r.lon, r.lat, r.mag]; });
  const W = sim.warnings, cnt = f => W.filter(f).length;
  const ef = [0, 0, 0, 0, 0, 0]; tors.forEach(t => ef[t[0]]++);
  day.res = {
    tor: tors.length, ef, maxEf: tors.length ? Math.max(...tors.map(t => t[0])) : -1,
    torW: cnt(w => w.type === 'TOR'), pds: cnt(w => w.type === 'TOR' && w.tag === 'pds'), tore: cnt(w => w.type === 'TOR' && w.tag === 'emergency'),
    svr: cnt(w => w.type === 'SVR'), ffw: cnt(w => w.type === 'FFW'), smw: cnt(w => w.type === 'SMW'),
    watches: (sim.watches || []).filter(w => w.kind !== 'FFA').length, mds: (sim.mds || []).length,
    hail: reps.filter(r => r[0] === 2).length, wind: reps.filter(r => r[0] === 1).length,
    states: st, tracks: tors, reps: reps.slice(0, 400),
    // every warning polygon (no statements), for the whole-season history map
    warn: W.filter(w => w.type !== 'SPS').slice(0, 300).map(w => [wkey(w), w.poly.map(p => [+p[0].toFixed(2), +p[1].toFixed(2)])]),
  };
  day.res.reports = day.res.tor + day.res.hail + day.res.wind;
  day.played = true;
  return day.res;
}

// ---------- season statistics ----------
const STATE_NAMES = { AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
export const stateName = st => STATE_NAMES[st] || st;
export function seasonStats(s) {
  const played = s.days.filter(d => d.res);
  const sum = k => played.reduce((a, d) => a + (d.res[k] || 0), 0);
  const st = {}; played.forEach(d => Object.entries(d.res.states || {}).forEach(([k, v]) => st[k] = (st[k] || 0) + v));
  const best = played.slice().sort((a, b) => (b.res.tor * 4 + b.res.reports) - (a.res.tor * 4 + a.res.reports))[0];
  const ef = [0, 0, 0, 0, 0, 0]; played.forEach(d => d.res.ef.forEach((v, i) => ef[i] += v));
  const topStates = Object.entries(st).sort((a, b) => b[1] - a[1]);
  return {
    days: played.length, tor: sum('tor'), ef, torW: sum('torW'), pds: sum('pds'), tore: sum('tore'), svr: sum('svr'), ffw: sum('ffw'), smw: sum('smw'),
    watches: sum('watches'), mds: sum('mds'), hail: sum('hail'), wind: sum('wind'), reports: sum('reports'),
    mdtDays: s.days.filter(d => d.risk === 4).length, highDays: s.days.filter(d => d.risk === 5).length,
    enhDays: s.days.filter(d => d.risk === 3).length, slgtDays: s.days.filter(d => d.risk === 2).length,
    quietDays: s.days.filter(d => d.risk === 0).length,
    best: best && (best.res.tor || best.res.reports) ? { date: best.date, i: best.i, tor: best.res.tor, reports: best.res.reports, risk: best.risk } : null,
    region: topStates[0] ? { st: topStates[0][0], name: stateName(topStates[0][0]), n: topStates[0][1] } : null, topStates: topStates.slice(0, 5),
  };
}
export const riskName = r => RISK_NAMES[r] || 'None';
