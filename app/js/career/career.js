// Forecaster Career: ranks, XP, achievements, shift weather and forecast verification.
// Everything here is fictional and simulated. No real forecasts or warnings.
import { mulberry32, hashString, clamp, distMi, pointInPoly } from '../util/core.js';
import { newSeason, generateDay, patternFor, unpackOutlook, addDays, fmtDay, dayScenario } from '../sim/season.js';
import { catAt, probAt, sigAt, outlookRisk } from '../sim/outlook.js';
import { OFFICES, officeAt, officeById, officeCounties, officeBBox } from './offices.js';
import { DIFFICULTY, fillAutoProbs } from './coach.js';

// ---------- ranks ----------
export const RANKS = [
  { name: 'Intern Forecaster', xp: 0 },
  { name: 'Junior Forecaster', xp: 600 },
  { name: 'Meteorologist', xp: 1800 },
  { name: 'Senior Meteorologist', xp: 4000 },
  { name: 'Lead Forecaster', xp: 7500 },
  { name: 'Warning Coordination Meteorologist', xp: 12500 },
  { name: 'Meteorological Supervisor', xp: 20000 },
  { name: 'Chief Meteorologist', xp: 32000 },
];
export function rankOf(xp) { let i = 0; while (i + 1 < RANKS.length && xp >= RANKS[i + 1].xp) i++; return i; }
export function rankProgress(xp) {
  const i = rankOf(xp); if (i === RANKS.length - 1) return { i, frac: 1, need: 0, next: null };
  const a = RANKS[i].xp, b = RANKS[i + 1].xp; return { i, frac: (xp - a) / (b - a), need: b - xp, next: RANKS[i + 1].name };
}

// ---------- achievements ----------
export const ACHIEVEMENTS = [
  ['first-outlook', 'First Forecast', 'Issue your first outlook.'],
  ['first-warning', 'First Warning', 'Issue your first warning.'],
  ['first-shift', 'On the Desk', 'Complete your first forecasting shift.'],
  ['accurate', 'Accurate Forecaster', 'Score 85% or better on an outlook on a day with severe weather.'],
  ['sharp', 'Sharp Eye', 'Score 95% or better on an outlook on a day with severe weather.'],
  ['quiet-call', 'Called the Quiet Day', 'Correctly forecast no severe weather in your area.'],
  ['outbreak', 'Outbreak Forecaster', 'Score 75%+ on a day with 8 or more tornadoes in your area.'],
  ['lead-time', 'Ahead of the Storm', 'Warn a tornado 15 minutes or more before it touches down.'],
  ['clean-sheet', 'Clean Sheet', 'Warn every tornado in your area with no false alarms (3+ tornadoes).'],
  ['pds-verified', 'Particularly Dangerous', 'Issue a PDS tornado warning that verifies.'],
  ['emergency-verified', 'Tornado Emergency', 'Issue a tornado emergency for a violent tornado.'],
  ['moderate-days', 'High Stakes', 'Work 5 shifts with a Moderate or High risk in your area.'],
  ['season-veteran', 'Season Veteran', 'Complete an entire tornado season.'],
  ['lead-met', 'Lead Meteorologist', 'Reach the Lead Forecaster rank.'],
  ['chief', 'Chief Meteorologist', 'Reach the top rank.'],
  ['milestone-25', 'Regular', 'Issue 25 forecasts.'],
  ['milestone-100', 'Career Milestone', 'Issue 100 forecasts.'],
  ['team-player', 'Team Player', 'Complete a shift on a multiplayer server.'],
].map(([id, name, desc]) => ({ id, name, desc }));

// ---------- profiles ----------
export const AVATARS = ['🌪️', '⛈️', '🌩️', '🌀', '📡', '🛰️', '🌡️', '🧭', '🌈', '❄️', '☀️', '🌊'];
export const AVATAR_COLORS = ['#3a7bff', '#1aa3ff', '#2fbf71', '#ffb020', '#ff5a5a', '#b06bff', '#ff4fc8', '#8a9bb3'];
const SEASON_START = '-03-15', SEASON_DAYS = 108;  // Mar 15 – Jun 30

export function newProfile({ name, avatar, color, office, year, difficulty }) {
  const id = 'fc-' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  const y = year || new Date().getFullYear() + 1;
  return {
    v: 1, id, name, avatar: avatar || AVATARS[0], color: color || AVATAR_COLORS[0], office: office || 'SPF', difficulty: DIFFICULTY[difficulty] ? difficulty : 'beginner', tutorials: {},
    created: new Date().toISOString(), xp: 0,
    stats: { shifts: 0, outlooks: 0, warnings: 0, tor: 0, svr: 0, ffw: 0, pds: 0, tore: 0, verifiedTor: 0, seasons: 0, accSum: 0, accN: 0, bigDays: 0 },
    achievements: {}, history: [],
    season: { seed: hashString(id) % 1000000, year: y, d: -1 },   // solo career weather: one season per year
    shift: null,
  };
}
export const accuracyOf = p => p.stats.accN ? Math.round(p.stats.accSum / p.stats.accN) : null;

// ---------- the weather for a shift ----------
// Career weather comes from the same season engine as Season mode, so days connect. Solo careers skip
// ahead to days that matter for your office (with the odd quiet day); multiplayer servers share one day.
function careerSeason(seed, year) { return newSeason({ name: 'Career ' + year, start: year + SEASON_START, n: SEASON_DAYS, seed }); }
export function seasonDay(seed, year, d) {
  const s = careerSeason(seed, year); const day = generateDay(s, patternFor(s), d);
  return { s, day };
}
function officeRisk(o, officeId) {
  let mx = 0; const cs = officeCounties(officeId);
  for (let i = 0; i < cs.length; i += 3) mx = Math.max(mx, catAt(o, cs[i].lon, cs[i].lat));
  const tstm = mx > 0 || cs.some((c, i) => i % 4 === 0 && (o.tstm || []).some(t => pointInPoly(c.lon, c.lat, t.ring)));
  return { cat: mx, tstm };
}
// the next solo shift for a profile: the next day with something going on in the office (or a quiet one now and then)
export function nextSoloDay(p) {
  const se = p.season; let { seed, year, d } = se;
  const rng = mulberry32((seed * 13 + year * 7 + d * 101) >>> 0);
  for (let k = 0; k < 14; k++) {
    d += k === 0 ? 1 : 1;
    if (d >= SEASON_DAYS) return { endOfSeason: true };
    const { day } = seasonDay(seed, year, d);
    const r = officeRisk(unpackOutlook(day.ol), p.office);
    if (r.cat >= 1 || (r.tstm && rng() < 0.35) || rng() < 0.08 || k >= 13) return { d, date: day.date };
  }
  return { endOfSeason: true };
}
// a multiplayer server's day: everyone in the same 90-minute block gets the same weather
export const BLOCK_MS = 90 * 60 * 1000;
export function serverDay(serverId, now = Date.now()) {
  const block = Math.floor(now / BLOCK_MS);
  const seed = hashString('srv:' + serverId) % 1000000, year = 2027 + Math.floor(block / SEASON_DAYS) % 40;
  const d = block % SEASON_DAYS;                 // consecutive days, so the weather carries over from one to the next
  return { seed, year, d, block, endsAt: (block + 1) * BLOCK_MS };
}

export function shiftScenario({ seed, year, d }, offices, label) {
  const s = careerSeason(seed, year);
  const sc = dayScenario(s, d);
  sc.name = `${label} · ${fmtDay(sc.date, true)}`;
  sc.season = null;
  sc.career = { offices: offices.slice(), seed, year, d };
  return sc;
}

// ---------- forecast guidance for the briefing ----------
// "Model guidance": the real threat fields, nudged off position and blurred, so it helps without giving the answer.
export function guidance(truth, seedKey, officeId) {
  const rng = mulberry32(hashString('gd:' + seedKey));
  const dx = (rng() - 0.5) * 2.2, dy = (rng() - 0.5) * 1.6;      // model position error (degrees)
  const bb = officeBBox(officeId); const pad = 4;
  const x0 = bb[0] - pad, x1 = bb[2] + pad, y0 = bb[1] - pad * 0.7, y1 = bb[3] + pad * 0.7, step = 0.5;
  const nx = Math.ceil((x1 - x0) / step), ny = Math.ceil((y1 - y0) / step);
  const ph = [rng() * 6, rng() * 6, rng() * 6];
  const noise = (x, y, k) => 0.5 + 0.25 * Math.sin(x * 0.9 + ph[k]) * Math.cos(y * 1.1 - ph[k]) + 0.25 * Math.sin((x + y) * 0.55 + ph[k] * 2);
  const cape = [], shear = [], stp = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const lon = x0 + (i + 0.5) * step, lat = y0 + (j + 0.5) * step, sx = lon - dx, sy = lat - dy;
    let c = 0, t = 0, w = 0, n = 0;
    for (const [ox, oy] of [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.5], [0, -0.5]]) {
      c += catAt(truth, sx + ox, sy + oy) + ((truth.tstm || []).some(r => pointInPoly(sx + ox, sy + oy, r.ring)) ? 0.6 : 0);
      t += probAt(truth, 'tornado', sx + ox, sy + oy); w += probAt(truth, 'wind', sx + ox, sy + oy); n++;
    }
    c /= n; t /= n; w /= n;
    cape.push(Math.round(clamp(c * 700 + noise(lon, lat, 0) * 900 - 250, 0, 5000) / 50) * 50);
    shear.push(Math.round(clamp(25 + c * 8 + w * 0.35 + noise(lon, lat, 1) * 18, 10, 85)));
    stp.push(+clamp(t / 7 + (noise(lon, lat, 2) - 0.5) * 1.2 * (c > 0.8 ? 1 : 0.3), 0, 9).toFixed(1));
  }
  return { x0, y0, step, nx, ny, cape, shear, stp, err: [dx, dy] };
}

// briefing text: what the "atmosphere" says, without giving the outlook away
export function briefingText(truth, sc, officeId) {
  const off = officeById(officeId); const r = officeRisk(truth, officeId);
  const mode = /QLCS|derecho/i.test(sc.setup) ? 'Storms are expected to organize into lines and bowing segments, with damaging wind the main concern.' :
    /Cold-season/.test(sc.setup) ? 'A strong cold front with intense wind fields. Fast-moving lines with embedded rotating storms are possible.' :
    /Warm front/.test(sc.setup) ? 'A warm front will lift north through the day. Storms near the boundary may rotate.' :
    /Dryline/.test(sc.setup) ? 'A dryline will sharpen through the afternoon. Storms that form along it may become supercells.' :
    'Discrete storms are possible where the cap weakens. Any storm that lasts could become a supercell.';
  const mot = `Storm motion around ${Math.round(sc.motion.spd)} mph toward the ${['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(((sc.motion.dir % 360) + 360) % 360 / 45) % 8]}.`;
  const lines = [
    `${off.name} (${off.id}) · ${off.city} · ${fmtDay(sc.date, true)}.`,
    r.cat || r.tstm ? `The weather pattern: ${sc.setup}. ${mode}` : 'High pressure over much of your area. Little in the way of organized storms is expected locally, but check the guidance for anything nearby.',
    mot,
    `Convection-allowing models start storms around ${sc.start.replace(/^0/, '')} local time and keep them going into the evening.`,
    'The guidance maps show forecast instability (CAPE), deep-layer shear and a tornado parameter. Models are rarely perfect: they can be off by 50 to 150 miles.',
  ];
  return lines;
}

// ---------- verification ----------
// Uses everything that happened in the office area: tornado tracks and severe hail/wind reports.
const TOR_C = [[0, 0], [1, 2], [2, 5], [3, 10], [4, 15], [5, 30], [5.6, 45], [6.2, 60]];
const WIND_C = [[0, 0], [1, 5], [2, 15], [3, 30], [4, 45], [4.8, 60], [5.4, 75], [6, 90]];
const HAIL_C = [[0, 0], [1, 5], [2, 15], [3, 30], [4, 45], [5, 60]];
const catFromProb = (tab, p) => { if (p <= 0) return 0; for (let i = 1; i < tab.length; i++) if (p <= tab[i][1]) { const [c0, p0] = tab[i - 1], [c1, p1] = tab[i]; return c0 + (c1 - c0) * (p - p0) / (p1 - p0); } return tab.at(-1)[0]; };

export function officeEvents(sim, officeId, t0 = 0) {
  const inO = (lon, lat) => officeAt(lon, lat).id === officeId;
  const tors = sim.tornadoes.filter(t => t.track.some(p => p[2] >= t0 && inO(p[0], p[1])));
  const torPts = []; for (const t of tors) for (const p of t.track) if (p[2] >= t0 && inO(p[0], p[1])) torPts.push([p[0], p[1]]);
  // one report per storm per hazard per 30 minutes is plenty
  const seen = new Set(), hail = [], wind = [];
  for (const r of sim.reports || []) {
    if (r.t < t0 || !inO(r.lon, r.lat)) continue;
    const k = `${r.storm}:${r.type}:${Math.floor(r.t / 1800)}`; if (seen.has(k)) continue; seen.add(k);
    (r.type === 'hail' ? hail : wind).push([r.lon, r.lat, r.t]);
  }
  return { tors, torPts, hail, wind };
}

// score one outlook against what happened (0..1 per part)
// Observed field: is there an event within 25 miles of each point (the way outlook probabilities are
// defined), smoothed over ~60 miles into a "practically perfect" probability. The simulation's own
// outlook (`ref`) sets the scale, so a forecast that matches the weather that was set up scores best.
const gridCache = new Map();
function officeGrid(officeId) {
  if (!gridCache.has(officeId)) {
    const bb = officeBBox(officeId), step = 0.25, cells = [];
    for (let y = bb[1]; y <= bb[3]; y += step) for (let x = bb[0]; x <= bb[2]; x += step) if (officeAt(x, y).id === officeId) cells.push([x, y]);
    gridCache.set(officeId, cells);
  }
  return gridCache.get(officeId);
}
function observed(cells, pts) {
  if (!pts.length) return cells.map(() => 0);
  const hit = cells.map(([x, y]) => pts.some(p => Math.abs(p[1] - y) < 0.4 && distMi(x, y, p[0], p[1]) < 25) ? 1 : 0);
  return cells.map(([x, y]) => {
    let s = 0, w = 0;
    cells.forEach(([u, v], j) => { const dx = (u - x) * 53, dy = (v - y) * 69; const d2 = dx * dx + dy * dy; if (d2 > 150 * 150) return; const k = Math.exp(-d2 / (2 * 60 * 60)); s += k * hit[j]; w += k; });
    return w ? s / w : 0;
  });
}
const obsCache = new WeakMap();
export function scoreOutlook(o, ev, officeId, ref) {
  const cells = officeGrid(officeId);
  let cache = obsCache.get(ev); if (!cache) { cache = {}; obsCache.set(ev, cache); }
  const part = (kind, pts, tab) => {
    const pp = cache[kind] ||= observed(cells, pts);
    // scale the observed field to the simulation's own outlook for this day
    const mObs = pp.reduce((a, b) => a + b, 0) / cells.length;
    const mRef = ref ? cells.reduce((a, [x, y]) => a + probAt(ref, kind, x, y) / 100, 0) / cells.length : 0;
    const k = mObs > 0.002 && mRef > 0.004 ? clamp(mRef / mObs, 0.2, 1.4) : 0.45;
    let err = 0, base = 0; const obsCat = [];
    cells.forEach(([x, y], i) => { const ob = Math.min(0.9, pp[i] * k), f = probAt(o, kind, x, y) / 100; err += (f - ob) ** 2; base += ob * ob; obsCat.push(catFromProb(tab, ob * 100)); });
    err /= cells.length; base /= cells.length;
    // 1 = perfect; 0 = no better than leaving it blank (on a quiet day, any area you drew counts against you)
    return { score: clamp(1 - err / Math.max(base, 0.002), 0, 1), obsCat };
  };
  const tor = part('tornado', ev.torPts, TOR_C), wind = part('wind', ev.wind, WIND_C), hail = part('hail', ev.hail, HAIL_C);
  // categorical: compare your risk level with the level the events supported, cell by cell over the whole
  // office (an overlap score: 1 = same levels in the same places, 0 = nothing in common). A small allowance
  // keeps a modest Marginal area on a quiet day from scoring zero.
  let diff = 0, union = 0, maxObs = 0, maxFc = 0;
  cells.forEach(([x, y], i) => {
    const obs = Math.max(tor.obsCat[i], wind.obsCat[i], hail.obsCat[i]); const fc = catAt(o, x, y);
    maxObs = Math.max(maxObs, obs); maxFc = Math.max(maxFc, fc);
    diff += Math.abs(fc - obs); union += Math.max(fc, obs);
  });
  const cat = union < 1e-6 ? 1 : clamp(1 - diff / (union + 0.12 * cells.length), 0, 1);
  const total = 0.4 * cat + 0.25 * tor.score + 0.2 * wind.score + 0.15 * hail.score;
  return { total, cat, tor: tor.score, wind: wind.score, hail: hail.score, obsMax: Math.round(maxObs), fcMax: maxFc };
}

// warnings: did they cover what happened, in time, without too many false alarms
export function scoreWarnings(sim, officeId, mine) {
  const ev = officeEvents(sim, officeId);
  const active = (w, t) => w.issued <= t && t <= (w.ended ?? w.expires);
  const torEv = ev.tors.map(t => { const p = t.track.find(q => officeAt(q[0], q[1]).id === officeId) || t.track[0]; return { t: p[2], lon: p[0], lat: p[1], ef: t.survey?.ef ?? 0, tor: t }; });
  let hit = 0, leadSum = 0, leadN = 0, early = 0;
  for (const e of torEv) {
    const ws = mine.filter(w => w.type === 'TOR' && active(w, e.t) && pointInPoly(e.lon, e.lat, w.poly));
    if (ws.length) { hit++; const lead = (e.t - Math.min(...ws.map(w => w.issued))) / 60; leadSum += Math.min(lead, 45); leadN++; if (lead > 60) early++; }
  }
  const sevEv = [...ev.hail, ...ev.wind].map(([lon, lat, t]) => ({ lon, lat, t }));
  let sevHit = 0; for (const e of sevEv) if (mine.some(w => (w.type === 'SVR' || w.type === 'TOR') && active(w, e.t) && pointInPoly(e.lon, e.lat, w.poly))) sevHit++;
  // a warning verifies if something severe happened inside it while it was in effect
  let falseAl = 0, pdsOk = 0, pdsBad = 0, emOk = 0, emBad = 0;
  for (const w of mine.filter(w => w.type === 'TOR' || w.type === 'SVR')) {
    const end = w.ended ?? w.expires;
    const torIn = ev.tors.filter(t => t.track.some(p => p[2] >= w.issued && p[2] <= end && pointInPoly(p[0], p[1], w.poly)));
    const sevIn = sevEv.some(e => e.t >= w.issued && e.t <= end && pointInPoly(e.lon, e.lat, w.poly));
    const ok = w.type === 'TOR' ? torIn.length > 0 : (sevIn || torIn.length > 0);
    if (!ok) falseAl++;
    const maxEf = Math.max(-1, ...torIn.map(t => t.survey?.ef ?? 0));
    if (w.tag === 'pds') { if (maxEf >= 3) pdsOk++; else pdsBad++; }
    if (w.tag === 'emergency') { if (maxEf >= 4) emOk++; else emBad++; }
  }
  const nW = mine.filter(w => w.type === 'TOR' || w.type === 'SVR').length;
  const nEv = torEv.length + sevEv.length;
  const pod = nEv ? (hit * 2 + sevHit) / (torEv.length * 2 + sevEv.length) : 1;
  const far = nW ? falseAl / nW : 0;
  const lead = leadN ? leadSum / leadN : 0;
  const leadScore = torEv.length ? clamp(lead / 15, 0, 1) : 1;
  const score = !nEv && !nW ? 1 : clamp(0.5 * pod + 0.3 * (1 - far) + 0.2 * leadScore - early * 0.05 - pdsBad * 0.06 - emBad * 0.12, 0, 1);
  return { score, pod, far, lead, nEv, nW, torEvents: torEv.length, torHit: hit, sevEvents: sevEv.length, sevHit, falseAl, pdsOk, pdsBad, emOk, emBad, maxLead: leadN ? Math.max(...torEv.map(e => { const ws = mine.filter(w => w.type === 'TOR' && active(w, e.t) && pointInPoly(e.lon, e.lat, w.poly)); return ws.length ? (e.t - Math.min(...ws.map(w => w.issued))) / 60 : 0; })) : 0 };
}

// discussion: is it a useful forecast discussion (length, hazards, timing, storm mode, places)?
export function scoreDiscussion(text, ev, officeId) {
  const t = (text || '').toLowerCase(); const words = t.split(/\s+/).filter(Boolean).length;
  if (words < 15) return { score: 0, words, notes: ['Too short to count. Aim for 40+ words.'] };
  let s = Math.min(0.35, words / 160); const notes = [];
  const any = (...k) => k.some(x => t.includes(x));
  if (any('tornado')) s += ev.tors.length ? 0.15 : 0.02; else if (ev.tors.length) notes.push('Tornadoes happened but the discussion never mentions them.');
  if (any('hail')) s += ev.hail.length ? 0.1 : 0.03;
  if (any('wind', 'gust', 'derecho', 'bow')) s += ev.wind.length ? 0.1 : 0.03;
  if (any('afternoon', 'evening', 'morning', 'overnight', ' pm', ' am', 'cdt', 'edt', 'mdt', 'pdt', 'z ')) s += 0.1; else notes.push('Say when storms are expected.');
  if (any('supercell', 'line', 'qlcs', 'discrete', 'cluster', 'squall', 'mcs')) s += 0.1; else notes.push('Mention the expected storm mode.');
  if (any('cape', 'shear', 'instability', 'helicity', 'srh', 'lapse', 'moisture', 'dew', 'front', 'dryline', 'cap')) s += 0.1; else notes.push('Explain the ingredients (instability, shear, moisture, boundaries).');
  const states = new Set(officeCounties(officeId).map(c => c.st));
  if ([...states].some(st => t.includes(stateLong(st)))) s += 0.05;
  return { score: clamp(s, 0, 1), words, notes };
}
const LONG = { AL: 'alabama', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado', CT: 'connecticut', DE: 'delaware', FL: 'florida', GA: 'georgia', ID: 'idaho', IL: 'illinois', IN: 'indiana', IA: 'iowa', KS: 'kansas', KY: 'kentucky', LA: 'louisiana', ME: 'maine', MD: 'maryland', MA: 'massachusetts', MI: 'michigan', MN: 'minnesota', MS: 'mississippi', MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'new hampshire', NJ: 'new jersey', NM: 'new mexico', NY: 'new york', NC: 'north carolina', ND: 'north dakota', OH: 'ohio', OK: 'oklahoma', OR: 'oregon', PA: 'pennsylvania', RI: 'rhode island', SC: 'south carolina', SD: 'south dakota', TN: 'tennessee', TX: 'texas', UT: 'utah', VT: 'vermont', VA: 'virginia', WA: 'washington', WV: 'west virginia', WI: 'wisconsin', WY: 'wyoming', DC: 'washington' };
const stateLong = st => LONG[st] || st.toLowerCase();

// ---------- the end-of-shift evaluation and XP ----------
// outlooks: [{t, o}] in the order issued (t = sim time). The first one (issued before storms) counts most;
// later updates count less and are only judged on what happened after they were issued.
export function evaluateShift(sim, officeId, outlooks, discussion, opts = {}) {
  const evAll = officeEvents(sim, officeId);
  const truth = sim.outlook;
  const diff = DIFFICULTY[opts.difficulty] ? opts.difficulty : 'advanced', D = DIFFICULTY[diff], rank = opts.rank ?? 7;
  // probabilities the player isn't responsible for yet are filled in from their categorical areas
  const prep = x => x && { ...x, o: fillAutoProbs(x.o, rank, diff) };
  const first = prep(outlooks[0]), last = outlooks.length > 1 ? prep(outlooks.at(-1)) : null;
  const s1 = first ? scoreOutlook(first.o, evAll, officeId, truth) : null;
  const s2 = last ? scoreOutlook(last.o, officeEvents(sim, officeId, last.t), officeId, truth) : null;
  const ref = scoreOutlook(truth, evAll, officeId, truth);     // the "expert" outlook, for comparison only
  // difficulty: beginners are graded gently, advanced players strictly (overforecasting still scores badly)
  const curve = v => Math.pow(clamp(v, 0, 1), D.curve);
  const outlook = curve(!s1 ? 0 : s2 ? 0.75 * s1.total + 0.25 * s2.total : s1.total);
  const mine = sim.warnings.filter(w => w.manual && !w.remote && w.ownerOffice === officeId);
  const warn = scoreWarnings(sim, officeId, mine); warn.score = curve(warn.score);
  const disc = scoreDiscussion(discussion, evAll, officeId);
  const big = evAll.tors.length >= 8 || officeRisk(truth, officeId).cat >= 4;
  const quiet = !evAll.tors.length && evAll.hail.length + evAll.wind.length < 2;
  // XP: completing the shift + how good the forecast was + warnings + discussion. Never negative.
  // Harder days are worth more: a quiet day is easy to get right.
  const tr = officeRisk(truth, officeId).cat;
  const wt = clamp(0.4 + 0.15 * Math.max(tr, s1?.obsMax ?? ref.obsMax), 0.4, 1.15);
  const xp = {
    shift: 50,
    outlook: s1 ? Math.round(170 * wt * Math.pow(outlook, 1.6)) : 0,
    accuracyBonus: s1 && outlook >= 0.85 && !quiet ? Math.round(80 * wt) : 0,
    warnings: warn.nEv || warn.nW ? Math.round(130 * Math.pow(warn.score, 1.4)) : 0,
    verifiedSpecial: warn.pdsOk * 25 + warn.emOk * 50,
    discussion: Math.round(40 * disc.score),
    outbreak: big ? 60 : 0,
    multiplayer: opts.multiplayer ? 20 : 0,
  };
  if (opts.assisted && xp.outlook) xp.outlook = Math.round(xp.outlook * 0.7);   // the recommended outlook, unchanged
  for (const k of Object.keys(xp)) if (k !== 'shift') xp[k] = Math.round(xp[k] * D.xp);
  const total = Object.values(xp).reduce((a, b) => a + b, 0);
  return {
    outlookScore: Math.round(outlook * 100), parts: s1 && { cat: Math.round(curve(s1.cat) * 100), tor: Math.round(curve(s1.tor) * 100), wind: Math.round(curve(s1.wind) * 100), hail: Math.round(curve(s1.hail) * 100) },
    update: s2 ? Math.round(s2.total * 100) : null, expert: Math.round(ref.total * 100), obsMax: s1?.obsMax ?? ref.obsMax, fcMax: s1?.fcMax ?? 0,
    warn: { ...warn, score: Math.round(warn.score * 100) }, disc: { ...disc, score: Math.round(disc.score * 100) },
    events: { tor: evAll.tors.length, maxEf: Math.max(-1, ...evAll.tors.map(t => t.survey?.ef ?? 0)), hail: evAll.hail.length, wind: evAll.wind.length },
    truthRisk: officeRisk(truth, officeId).cat, big, quiet, xp, xpTotal: total, issued: !!first, difficulty: diff, assisted: !!opts.assisted,
    parts1: s1 ? { cat: s1.cat, tor: s1.tor, wind: s1.wind, hail: s1.hail } : null,
  };
}

// apply a finished shift to the profile (once per shift id), returns the newly unlocked achievements
export function applyShift(p, shift, res) {
  if (p.history.some(h => h.id === shift.id)) return [];
  const before = rankOf(p.xp);
  p.xp += res.xpTotal;
  const st = p.stats; st.shifts++;
  if (res.issued) { st.outlooks += shift.outlooks.length; st.accSum += res.outlookScore; st.accN++; }
  const mine = shift.warnCounts || {};
  st.warnings += mine.all || 0; st.tor += mine.tor || 0; st.svr += mine.svr || 0; st.ffw += mine.ffw || 0; st.pds += mine.pds || 0; st.tore += mine.tore || 0;
  st.verifiedTor += res.warn.torHit; if (res.big) st.bigDays++;
  p.history.unshift({ id: shift.id, date: shift.date, office: shift.office, mp: !!shift.server, diff: res.difficulty, risk: res.truthRisk, myRisk: res.fcMax, acc: res.issued ? res.outlookScore : null, warn: res.warn.score, disc: res.disc.score, xp: res.xpTotal, tor: res.events.tor, maxEf: res.events.maxEf, when: new Date().toISOString(), rank: rankOf(p.xp) });
  if (p.history.length > 400) p.history.length = 400;
  const got = [];
  const give = id => { if (!p.achievements[id]) { p.achievements[id] = new Date().toISOString(); got.push(ACHIEVEMENTS.find(a => a.id === id)); } };
  if (res.issued) give('first-outlook');
  if ((mine.all || 0) > 0) give('first-warning');
  give('first-shift');
  if (res.issued && !res.quiet && res.outlookScore >= 85) give('accurate');
  if (res.issued && !res.quiet && res.outlookScore >= 95) give('sharp');
  if (res.issued && res.quiet && res.fcMax === 0 && res.outlookScore >= 80) give('quiet-call');
  if (res.issued && res.events.tor >= 8 && res.outlookScore >= 75) give('outbreak');
  if (res.warn.maxLead >= 15) give('lead-time');
  if (res.warn.torEvents >= 3 && res.warn.torHit === res.warn.torEvents && res.warn.falseAl === 0) give('clean-sheet');
  if (res.warn.pdsOk) give('pds-verified');
  if (res.warn.emOk) give('emergency-verified');
  if (p.history.filter(h => h.risk >= 4).length >= 5) give('moderate-days');
  if (st.outlooks >= 25) give('milestone-25');
  if (st.outlooks >= 100) give('milestone-100');
  if (shift.server) give('team-player');
  if (rankOf(p.xp) >= 4) give('lead-met');
  if (rankOf(p.xp) >= 7) give('chief');
  return { got, rankUp: rankOf(p.xp) > before ? RANKS[rankOf(p.xp)].name : null };
}
export function completeSeason(p) {
  p.stats.seasons++; p.xp += 500;
  p.history.unshift({ id: 'season-' + p.season.year, date: p.season.year + '-06-30', office: p.office, season: true, xp: 500, when: new Date().toISOString(), rank: rankOf(p.xp) });
  const got = []; if (!p.achievements['season-veteran']) { p.achievements['season-veteran'] = new Date().toISOString(); got.push(ACHIEVEMENTS.find(a => a.id === 'season-veteran')); }
  p.season = { ...p.season, year: p.season.year + 1, d: -1 };
  return got;
}
export { OFFICES, officeById, officeAt, officeCounties, officeBBox, officeRisk, fmtDay, addDays, unpackOutlook };
