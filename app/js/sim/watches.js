// SPC-style watches and mesoscale discussions, plus NWS flood watches. All simulated.
//  - Mesoscale discussion (MD): issued ~30-60 min before a watch for an area where severe storms are about
//    to form or move in ("watch likely"), sometimes for marginal areas ("watch unlikely"), and for
//    watches with ongoing tornado activity ("continues").
//  - Tornado / severe thunderstorm watch: a set of whole counties around where severe storms are
//    expected for the next several hours. PDS when the outlook has a significant tornado or wind area.
//  - Flood watch: whole counties under a heavy-rain setup (rain shields, squall lines, slow storms), for the day.
// Uses its own random numbers so it never changes the storms themselves.
import { mulberry32, offsetMiles, DEG, clamp, distMi, pointInPoly, polyBBox } from '../util/core.js';
import { GEO, countyRing, isWater } from '../geo/geodata.js';
import { catAt, probAt, sigAt, blob } from './outlook.js';

export const WATCH_TYPES = {
  TOA: { name: 'Tornado Watch', short: 'TOR WATCH', color: '#c4121f' },
  SVA: { name: 'Severe Thunderstorm Watch', short: 'SVR WATCH', color: '#ffd400' },
  FFA: { name: 'Flood Watch', short: 'FLOOD WATCH', color: '#2fa36b' },
};
export const MD_COLOR = '#b48cff';

const STATE_NAMES = { AL: 'Alabama', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'the District of Columbia', FL: 'Florida', GA: 'Georgia', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
const PART = ['northern', 'northeast', 'eastern', 'southeast', 'southern', 'southwest', 'western', 'northwest'];

export function initWatches(sim) {
  sim.watches = []; sim.mds = []; sim.pendingWatches = []; sim.quietAreas = [];
  sim.wrng = mulberry32((sim.scenario.seed ^ 0xa7c35) >>> 0);
  const doy = Math.floor((Date.parse(sim.scenario.date) - Date.parse(sim.scenario.date.slice(0, 4) + '-01-01')) / 864e5) || 90;
  sim.watchNum = 20 + Math.round(doy * 1.45 + sim.wrng() * 20);       // numbering grows through the year, like SPC's
  sim.mdNum = 100 + Math.round(doy * 5.2 + sim.wrng() * 40);
  sim.lastMarginalMd = -1e9;
}

export const activeWatches = sim => (sim.watches || []).filter(w => w.status === 'active');
export const activeMds = sim => (sim.mds || []).filter(m => m.status === 'active');

// ---------------------------------------------------------------- main update (every 5 sim minutes)
export function updateWatches(sim) {
  if (!sim.watches) initWatches(sim);
  if (sim.t % 300 !== 0) return;
  for (const w of sim.watches) if (w.status === 'active' && sim.t >= w.expires) { w.status = 'expired'; w.ended = sim.t; }
  for (const m of sim.mds) if (m.status === 'active' && sim.t >= m.expires) { m.status = 'expired'; m.ended = sim.t; }
  if (!GEO.countyPolys) return;                                    // county shapes not loaded (shouldn't happen in the app)
  if (sim.t === 0) floodWatch(sim);

  // pending watches: issue when due, or right away once a storm in the area is warned
  for (const p of sim.pendingWatches.slice()) {
    const warned = p.storms.some(id => { const s = sim.stormById.get(id); return s && (s.warnedSvr || s.warnedTor) && sim.allActiveWarnings().some(w => w.stormId === id && (w.type === 'SVR' || w.type === 'TOR')); });
    if (sim.t >= p.at || warned) {
      sim.pendingWatches.splice(sim.pendingWatches.indexOf(p), 1);
      if (!issueWatch(sim, p)) sim.quietAreas.push({ ring: p.box, until: sim.t + 2 * 3600 });
    }
  }

  // where severe storms are now, or will be within ~90 minutes, that no watch covers yet
  // (a watch is triggered by storms within ~90 min, but sized for everything expected over the next 3 h nearby)
  sim.quietAreas = (sim.quietAreas || []).filter(q => q.until > sim.t);
  const all = severeTargets(sim, 3 * 3600).filter(pt => !covered(sim, pt.lon, pt.lat) && !isWater(pt.lon, pt.lat));
  const pts = all.filter(p => p.t <= sim.t + 5400);
  if (pts.length) {
    pts.sort((a, b) => a.t - b.t);
    const seed = pts[0];
    const cl = all.filter(p => distMi(p.lon, p.lat, seed.lon, seed.lat) < 230);
    const o = sim.outlook;
    // watches need an organized threat: several severe storms, more of them in lower risk areas
    const maxCat = Math.max(...cl.map(p => catAt(o, p.lon, p.lat)));
    const need = maxCat >= 4 ? 2 : maxCat === 3 ? 3 : maxCat === 2 ? 4 : 6;
    if (cl.length < need) return;
    const box = watchBox(sim, cl);
    // lower risks: often just a "watch unlikely" discussion, and the area is left alone for a while
    if (maxCat <= 2 && sim.wrng() < 0.55 || maxCat === 3 && sim.wrng() < 0.2) {
      sim.quietAreas.push({ ring: box, until: sim.t + 3 * 3600 });
      issueMd(sim, { kind: 'watch-unlikely', pts: cl, prob: 20 + Math.round(sim.wrng() * 15) });
      return;
    }
    const torP = Math.max(...cl.map(p => probAt(o, 'tornado', p.lon, p.lat)));
    const tornadic = torP >= 5 || cl.some(p => p.rot);
    const kind = tornadic ? 'TOA' : 'SVA';
    const pds = kind === 'TOA' ? (torP >= 15 && cl.some(p => sigAt(o, 'tornado', p.lon, p.lat) >= 1)) : cl.some(p => sigAt(o, 'wind', p.lon, p.lat) >= 1) && /QLCS|Derecho/i.test(sim.scenario.setup);
    const soon = cl.some(p => p.now && p.sev);                          // already severe: watch right away
    const lead = soon ? 600 : Math.round((30 + sim.wrng() * 25) * 60);
    const p = { at: sim.t + lead, kind, pds, box, storms: [...new Set(cl.map(q => q.id).filter(Boolean))], prob: soon ? 95 : tornadic ? 80 : 60 + Math.round(sim.wrng() * 20) };
    sim.pendingWatches.push(p);
    issueMd(sim, { kind: 'watch-likely', pts: cl, watchKind: kind, pds, prob: p.prob, pending: p });
  }

  // marginal areas: strong but mostly sub-severe storms → occasional "watch unlikely" discussion
  if (sim.t - sim.lastMarginalMd > 2.5 * 3600) {
    const weak = sim.storms.filter(s => s.alive && s.intensity > 0.6 && s.type !== 'stratiform' && !covered(sim, s.lon, s.lat) && catAt(sim.outlook, s.lon, s.lat) >= 1);
    if (weak.length >= 4 && sim.wrng() < 0.35) {
      const c = weak.filter(s => distMi(s.lon, s.lat, weak[0].lon, weak[0].lat) < 150 && !mdNear(sim, s.lon, s.lat));
      if (c.length >= 2) { sim.lastMarginalMd = sim.t; issueMd(sim, { kind: 'watch-unlikely', pts: c.map(s => ({ lon: s.lon, lat: s.lat })), prob: 20 }); }
    }
  }

  // ongoing tornado activity in a watch → "continues" discussion every ~2 h
  for (const w of activeWatches(sim)) {
    if (w.kind !== 'TOA' || sim.t - (w.lastMd ?? w.issued) < 2 * 3600) continue;
    const tw = sim.allActiveWarnings().filter(x => x.type === 'TOR' && pointInPoly(...centroid(x.poly), w.box));
    if (tw.length >= 2) { w.lastMd = sim.t; issueMd(sim, { kind: 'continues', pts: tw.map(x => { const [lon, lat] = centroid(x.poly); return { lon, lat }; }), watch: w }); }
  }
}

const centroid = poly => poly.reduce((m, p) => [m[0] + p[0] / poly.length, m[1] + p[1] / poly.length], [0, 0]);
// an area already handled: inside a watch (or a pending one), near an active discussion, or recently judged "watch unlikely"
function covered(sim, lon, lat) {
  return activeWatches(sim).some(w => w.kind !== 'FFA' && w.expires - sim.t > 1800 && pointInPoly(lon, lat, w.box))
    || sim.pendingWatches.some(p => pointInPoly(lon, lat, p.box))
    || (sim.quietAreas || []).some(q => pointInPoly(lon, lat, q.ring))
    || mdNear(sim, lon, lat);
}
function mdNear(sim, lon, lat) {
  return activeMds(sim).some(m => m.kind !== 'continues' && (pointInPoly(lon, lat, m.ring) || distMi(lon, lat, m.cx, m.cy) < 140));
}

// storms that are (or will soon be) able to go severe: active ones and those planned in the next 90 min
function severeTargets(sim, horizon) {
  const out = []; const o = sim.outlook;
  for (const s of sim.storms) {
    if (!s.alive || !s.sev || s.type === 'stratiform' || s.type === 'pulse' && s.intensity < 0.55) continue;
    if (s.manual) continue;
    out.push({ lon: s.lon, lat: s.lat, t: sim.t, id: s.id, now: true, sev: s.intensity > 0.75, rot: s.type === 'supercell' && s.tp >= 0.5 && catAt(o, s.lon, s.lat) >= 2, dir: s.dir, spd: s.spd });
  }
  for (const p of sim.plan) {
    if (p.t > sim.t + horizon) break;
    if (!p.sev || p.type === 'stratiform' || p.type === 'pulse') continue;
    const dir = p.dir ?? sim.scenario.motion.dir, spd = p.spd ?? sim.scenario.motion.spd, mi = spd * 0.75;
    const [lon, lat] = offsetMiles(p.lon, p.lat, mi * Math.sin(dir * DEG), mi * Math.cos(dir * DEG));
    out.push({ lon, lat, t: p.t, id: null, now: false, sev: false, rot: p.type === 'supercell' && (p.tp ?? 0) >= 0.5 && catAt(o, lon, lat) >= 2, dir, spd });
  }
  return out;
}

// a rectangle-ish box laid along the storm motion, covering where the storms go over the next few hours
function watchBox(sim, pts) {
  const dir = pts.reduce((a, p) => a + (p.dir ?? sim.scenario.motion.dir), 0) / pts.length;
  const spd = pts.reduce((a, p) => a + (p.spd ?? sim.scenario.motion.spd), 0) / pts.length;
  const cx = pts.reduce((a, p) => a + p.lon, 0) / pts.length, cy = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const sn = Math.sin(dir * DEG), cs = Math.cos(dir * DEG), mpl = 69.05 * Math.cos(cy * DEG);
  const uv = pts.map(p => { const x = (p.lon - cx) * mpl, y = (p.lat - cy) * 69.05; return [x * sn + y * cs, x * cs - y * sn]; });
  let u0 = Math.min(...uv.map(q => q[0])) - 40, u1 = Math.max(...uv.map(q => q[0])) + clamp(spd * 2.8, 90, 160);
  let v0 = Math.min(...uv.map(q => q[1])) - 65, v1 = Math.max(...uv.map(q => q[1])) + 65;
  if (u1 - u0 < 230) u0 = u1 - 230;                                   // watches are big: at least ~230 x 160 miles
  if (v1 - v0 < 160) { const m = (v0 + v1) / 2; v0 = m - 80; v1 = m + 80; }
  if (u1 - u0 > 360) u0 = u1 - 360; if (v1 - v0 > 280) { const m = (v0 + v1) / 2; v0 = m - 140; v1 = m + 140; }
  const sk = (sim.wrng() - 0.5) * 30;                                 // SPC boxes are often slanted parallelograms
  return [[u0, v0 - sk], [u1, v0 + sk], [u1, v1 + sk], [u0, v1 - sk]].map(([u, v]) => offsetMiles(cx, cy, u * sn + v * cs, u * cs - v * sn));
}

// Counties a watch would otherwise skip but that it completely surrounds are added, so a watch never has
// holes in it. Two counties are neighbours when they share border points.
let vIndex = null;
function vertexIndex() {
  if (vIndex) return vIndex;
  vIndex = new Map();
  for (const c of GEO.countyList) if (c.rings) for (const r of c.rings) for (const [x, y] of r) { const k = x.toFixed(2) + ',' + y.toFixed(2); let a = vIndex.get(k); if (!a) vIndex.set(k, a = new Set()); a.add(c.idx); }
  return vIndex;
}
function neighbours(c) {
  const V = vertexIndex(), count = new Map();
  for (const r of c.rings) for (const [x, y] of r) for (const j of V.get(x.toFixed(2) + ',' + y.toFixed(2)) || []) if (j !== c.idx) count.set(j, (count.get(j) || 0) + 1);
  return [...count].filter(([, n]) => n >= 2).map(([j]) => j);
}
export function fillHoles(counties, allowed = () => true) {
  const sel = new Set(counties.map(c => c.idx)), out = counties.slice();
  for (let pass = 0; pass < 4; pass++) {
    let added = 0; const cand = new Set();
    for (const c of out) for (const j of neighbours(c)) if (!sel.has(j)) cand.add(j);
    for (const j of cand) {
      const c = GEO.countyList[j]; if (!c?.rings || !allowed(c)) continue;
      const nb = neighbours(c); if (nb.length >= 2 && nb.every(k => sel.has(k))) { sel.add(j); out.push(c); added++; }
    }
    if (!added) break;
  }
  return out;
}
// Tidy a watch's county set like a forecaster would: fill bays and notches (a county bordered mostly by the
// watch joins it, if it's near the box) and drop one-county spurs that only touch the watch on one side.
export function tidyCounties(counties, allowed = () => true, ring = null) {
  let big = null;
  if (ring) { const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length, cy = ring.reduce((a, p) => a + p[1], 0) / ring.length; big = ring.map(([x, y]) => [cx + (x - cx) * 1.15, cy + (y - cy) * 1.15]); }
  const sel = new Set(counties.map(c => c.idx));
  for (let pass = 0; pass < 3; pass++) {
    let changed = 0; const cand = new Set();
    for (const i of sel) for (const j of neighbours(GEO.countyList[i])) if (!sel.has(j)) cand.add(j);
    for (const j of cand) {
      const c = GEO.countyList[j]; if (!c?.rings || !allowed(c)) continue;
      const nb = neighbours(c), inW = nb.filter(k => sel.has(k)).length;
      const surrounded = nb.length >= 2 && inW === nb.length;
      if (surrounded || (nb.length >= 3 && inW / nb.length >= 0.6 && (!big || pointInPoly(c.lon, c.lat, big)))) { sel.add(j); changed++; }
    }
    for (const i of [...sel]) {
      const nb = neighbours(GEO.countyList[i]); const inW = nb.filter(k => sel.has(k)).length;
      if (nb.length >= 3 && inW <= 1 && sel.size > 8) { sel.delete(i); changed++; }
    }
    if (!changed) break;
  }
  return [...sel].map(i => GEO.countyList[i]);
}
function countiesIn(ring, pred = () => true) {
  const bb = polyBBox(ring);
  return GEO.countyList.filter(c => c.rings && c.lon >= bb[0] && c.lon <= bb[2] && c.lat >= bb[1] && c.lat <= bb[3] && pointInPoly(c.lon, c.lat, ring) && pred(c));
}

// outer edges of a group of counties (edges shared by two counties in the group cancel out)
export function outline(counties) {
  const seen = new Map(), set = new Set(counties.map(c => c.idx));
  const enclave = c => { const nb = neighbours(c); return nb.length <= 1 && (nb.length === 0 || set.has(nb[0])) && counties.some(o => o !== c && o.rings.some(r => pointInPoly(c.lon, c.lat, r))); };
  for (const c of counties) if (!enclave(c)) for (const r of c.rings) for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length];
    const ka = a[0].toFixed(2) + ',' + a[1].toFixed(2), kb = b[0].toFixed(2) + ',' + b[1].toFixed(2);
    if (ka === kb) continue;
    const k = ka < kb ? ka + '|' + kb : kb + '|' + ka;
    if (seen.has(k)) seen.delete(k); else seen.set(k, [a[0], a[1], b[0], b[1]]);
  }
  return [...seen.values()];
}

// "Portions of northeast Texas, southern Oklahoma and southwest Arkansas"
export function areaText(counties) {
  const by = {};
  for (const c of counties) (by[c.st] ||= []).push(c);
  const parts = Object.entries(by).sort((a, b) => b[1].length - a[1].length).slice(0, 5).map(([st, cs]) => {
    const name = STATE_NAMES[st] || st; const lab = GEO.stateLabels.find(s => s.st === st);
    const total = GEO.countyList.filter(c => c.st === st).length;
    if (cs.length > total * 0.75) return name;
    if (!lab) return name;
    const x = cs.reduce((a, c) => a + c.lon, 0) / cs.length - lab.lon, y = cs.reduce((a, c) => a + c.lat, 0) / cs.length - lab.lat;
    if (Math.hypot(x, y * 1.3) < 0.9) return `central ${name}`;
    const a = (Math.atan2(x, y) / DEG + 360 + 22.5) % 360; return `${PART[Math.floor(a / 45)]} ${name}`;
  });
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) : parts[0] || 'the area';
}

function issueWatch(sim, p) {
  // tornado and severe thunderstorm watches never overlap: counties already in one are left out of the new one
  const taken = new Set(activeWatches(sim).filter(w => w.kind !== 'FFA').flatMap(w => w.counties));
  // whole counties in the box (coastal and lake counties included), then any county the watch surrounds
  const counties = tidyCounties(countiesIn(p.box, c => !taken.has(c.idx)), c => !taken.has(c.idx), p.box);
  if (counties.length < 6) return;
  const dur = Math.round((5.5 + sim.wrng() * 2.5) * 2) / 2 * 3600;
  const w = {
    id: `WW${String(++sim.watchNum).padStart(4, '0')}`, num: sim.watchNum, kind: p.kind, pds: p.pds,
    issued: sim.t, expires: sim.t + dur, status: 'active', box: p.box, counties: counties.map(c => c.idx),
    edges: outline(counties), area: areaText(counties), nCounties: counties.length,
    states: [...new Set(counties.map(c => c.st))], threats: threats(sim, p),
  };
  sim.watches.push(w);
  sim.log('WATCH', `${w.pds ? 'PDS ' : ''}${WATCH_TYPES[w.kind].name} ${w.num} issued for ${w.nCounties} counties in ${w.area}`, { watch: w.id, kind: w.kind });
  return w;
}

function threats(sim, p) {
  const o = sim.outlook; const c = p.box.reduce((m, q) => [m[0] + q[0] / 4, m[1] + q[1] / 4], [0, 0]);
  const tor = probAt(o, 'tornado', c[0], c[1]), hail = probAt(o, 'hail', c[0], c[1]), wind = probAt(o, 'wind', c[0], c[1]);
  const t = [];
  if (p.kind === 'TOA') t.push(p.pds ? 'Numerous tornadoes and several intense tornadoes likely' : tor >= 10 ? 'Several tornadoes and a few intense tornadoes likely' : 'A few tornadoes likely with a couple intense tornadoes possible');
  t.push(hail >= 30 || sigAt(o, 'hail', c[0], c[1]) ? 'Widespread large hail and isolated very large hail events to 3 inches in diameter likely' : hail >= 15 ? 'Scattered large hail and isolated very large hail events to 2 inches in diameter likely' : 'Isolated large hail events to 1.5 inches in diameter possible');
  t.push(p.pds && p.kind === 'SVA' ? 'Widespread damaging winds and isolated significant gusts to 100 mph likely' : wind >= 30 ? 'Scattered damaging winds and isolated significant gusts to 80 mph likely' : 'Scattered damaging wind gusts to 70 mph possible');
  return t;
}

function issueMd(sim, o) {
  const pts = o.pts; const cx = pts.reduce((a, p) => a + p.lon, 0) / pts.length, cy = pts.reduce((a, p) => a + p.lat, 0) / pts.length;
  const spread = Math.max(...pts.map(p => distMi(p.lon, p.lat, cx, cy)));
  const dir = sim.scenario.motion.dir;
  const ring = blob(sim.wrng, cx, cy, clamp(spread + 70, 80, 190), clamp(spread * 0.7 + 50, 55, 130), dir, 0.22, 24).map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]);
  const counties = countiesIn(ring);
  const md = {
    id: `MD${String(++sim.mdNum).padStart(4, '0')}`, num: sim.mdNum, kind: o.kind, prob: o.prob ?? null,
    watchKind: o.watchKind || o.watch?.kind || null, pds: !!o.pds, watchNum: o.watch?.num ?? null,
    issued: sim.t, expires: sim.t + (o.kind === 'continues' ? 5400 : 7200), status: 'active', ring, cx, cy,
    area: areaText(counties.length >= 2 ? counties : GEO.countyList.filter(c => c.rings).sort((a, b) => distMi(a.lon, a.lat, cx, cy) - distMi(b.lon, b.lat, cx, cy)).slice(0, 6)),
    summary: mdSummary(sim, o, cx, cy),
  };
  if (o.pending) o.pending.md = md.id;
  sim.mds.push(md);
  const concern = md.kind === 'continues' ? `Tornado Watch ${md.watchNum} continues` : md.kind === 'watch-unlikely' ? 'Severe potential, watch unlikely' : `${md.pds ? 'PDS ' : ''}${WATCH_TYPES[md.watchKind].name} likely (${md.prob}%)`;
  sim.log('MD', `Mesoscale Discussion ${md.num} · ${concern} · ${md.area}`, { md: md.id });
  return md;
}

function mdSummary(sim, o, lon, lat) {
  const ol = sim.outlook, tor = probAt(ol, 'tornado', lon, lat), qlcs = /QLCS|Derecho/i.test(sim.scenario.setup);
  if (o.kind === 'continues') return 'The risk for tornadoes continues across the watch area. Several rotating storms are ongoing, and the environment remains favorable for additional tornadoes, some of which could be strong, over the next couple of hours.';
  if (o.kind === 'watch-unlikely') return 'Isolated strong to marginally severe storms may produce gusty winds and small hail through the afternoon. Weak shear and limited instability should keep the overall threat too isolated for a watch.';
  const mode = qlcs ? 'A line of storms is expected to organize and move east' : o.watchKind === 'TOA' ? 'Discrete supercells are expected to develop along and ahead of the dryline/warm front' : 'Storms are expected to intensify and grow into clusters as they move into a more unstable airmass';
  const haz = o.watchKind === 'TOA' ? (tor >= 15 ? 'tornadoes, some of which could be strong to intense, very large hail and damaging winds' : 'tornadoes, large hail and damaging winds') : qlcs ? 'widespread damaging winds and isolated large hail' : 'large hail and damaging winds';
  return `${mode} over the next 1 to 2 hours. Strong instability and increasing deep-layer shear will support organized severe storms capable of ${haz}. A ${WATCH_TYPES[o.watchKind].name.toLowerCase()} will likely be needed.`;
}

// flood watch for the day: rain shields, squall lines, or slow-moving storms over the same areas
function floodWatch(sim) {
  const sc = sim.scenario, o = sim.outlook; const slow = sc.motion.spd < 28, qlcs = /QLCS|Derecho/i.test(sc.setup);
  const shields = [...sim.plan.filter(p => p.type === 'stratiform'), ...sim.storms.filter(s => s.type === 'stratiform')];
  if (!slow && !qlcs && !shields.length) return;
  if (sim.wrng() > (slow && shields.length ? 0.45 : slow || shields.length ? 0.28 : 0.18)) return;   // flood watches are uncommon
  let counties = [];
  if (shields.length) {
    const pts = [];
    for (const p of shields) for (let h = 0; h <= sim.endT / 3600; h += 1) { const mi = (p.spd ?? sc.motion.spd) * h; pts.push(offsetMiles(p.lon, p.lat, mi * Math.sin(p.dir * DEG), mi * Math.cos(p.dir * DEG))); }
    counties = GEO.countyList.filter(c => c.rings && pts.some(([x, y]) => distMi(c.lon, c.lat, x, y) < 55));
  } else counties = GEO.countyList.filter(c => c.rings && catAt(o, c.lon, c.lat) >= 2);
  counties = tidyCounties(counties.slice(0, 140));
  if (counties.length < 4) return;
  const w = {
    id: `FA${String(Math.floor(sim.wrng() * 900) + 100)}`, num: null, kind: 'FFA', pds: false,
    issued: 0, expires: sim.endT + 6 * 3600, status: 'active', box: null, counties: counties.map(c => c.idx),
    edges: outline(counties), area: areaText(counties), nCounties: counties.length, states: [...new Set(counties.map(c => c.st))],
    threats: [shields.length ? 'Periods of heavy rain may produce 2 to 4 inches of rain, with locally higher amounts' : 'Repeated rounds of thunderstorms may produce 2 to 3 inches of rain in a short time'],
  };
  sim.watches.push(w);
  sim.log('WATCH', `Flood Watch in effect for ${w.nCounties} counties in ${w.area}`, { watch: w.id, kind: 'FFA' });
}
