// Tornado genesis, motion, intensity and damage survey generation.
import { offsetMiles, DEG, clamp, distMi, mulberry32, miPerDegLon } from '../util/core.js';
const smoothstep = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
import { GEO, nearTown } from '../geo/geodata.js';
import { fromLocal, mesoLocal } from './storms.js';

export const EF_COLORS = ['#7fe8d0', '#1aff6a', '#e6e619', '#ff8c1a', '#ff3b1a', '#ff3dff'];
export const EF_LABEL = i => i < 0 ? 'EFU' : 'EF' + i;
export function efFromWind(w) { return w < 65 ? -1 : w < 86 ? 0 : w < 111 ? 1 : w < 136 ? 2 : w < 166 ? 3 : w < 201 ? 4 : 5; }
const EF_RANGE = [[65, 85], [86, 110], [111, 135], [136, 165], [166, 200], [201, 245]];
const DUR = [[120, 480], [240, 780], [480, 1500], [900, 2400], [1500, 4200], [2400, 5400]];
const WIDTH = [[30, 150], [80, 350], [180, 700], [350, 1200], [600, 2000], [900, 2600]];

export function tryGenesis(sim, s, dt) {
  if (s.tornadoId || sim.t < s.cooldown || s.intensity < 0.62) return;
  if ((s.envRot ?? 1) < 0.3) return; // no tornadoes outside the outlook risk areas
  const thr = s.type === 'line' ? 0.5 : 0.6;
  if (s.meso < thr) return;
  const p = 0.0045 * (dt / 10) * ((s.meso - thr) / (1 - thr) + 0.15) * (0.25 + s.tp);
  if (sim.rng() < p) spawnTornado(sim, s);
}

export function spawnTornado(sim, s, forceEF) {
  const rng = sim.rng; const k = clamp(s.tp * (0.55 + s.meso * 0.6) + s.sig * 0.12, 0, 1.3);
  let ef = forceEF;
  if (ef == null) {
    const w = [1, 0.8, 0.3 + k * 0.4, 0.06 + k * 0.42, k > 0.55 ? (k - 0.45) * 0.55 : 0.004, k > 0.95 ? (k - 0.9) * 0.18 : 0];
    if (s.type === 'line') { w[3] *= 0.25; w[4] *= 0.05; w[5] = 0; }
    const tot = w.reduce((a, b) => a + b); let r = rng() * tot; ef = 0;
    for (let i = 0; i < 6; i++) { r -= w[i]; if (r <= 0) { ef = i; break; } }
  }
  const [a, b] = EF_RANGE[ef], [d0, d1] = DUR[ef], [w0, w1] = WIDTH[ef];
  const [lon, lat] = fromLocal(s, ...mesoLocal(s));
  const id = `T${String(++sim.tornadoSeq).padStart(3, '0')}`;
  const tor = {
    id, stormId: s.id, active: true, start: sim.t, life: rng.range(d0, d1), end: null,
    lon, lat, dir: s.dir + rng.range(-4, 6), spd: s.spd * (s.spdK || 1),
    peak: Math.round(rng.range(a, b)), wind: 65, maxWind: 65, width: 0, maxWidth: Math.round(rng.range(w0, w1)),
    dmgFactor: rng.range(0.85, 1.0), pathMi: 0, buildings: 0, destroyed: 0, roads: 0,
    track: [[+lon.toFixed(4), +lat.toFixed(4), sim.t, 65, 10]], warningId: null,
    rainWrapped: s.type === 'line' || rng() < 0.25, town: nearTown(lon, lat), survey: null,
  };
  s.tornadoId = id; s.tornadoCount++;
  sim.tornadoes.push(tor); sim.tornadoById.set(id, tor);
  sim.log('TOUCHDOWN', `Tornado ${id} touched down ${describe(tor)}`, { tornado: id, storm: s.id });
  return tor;
}
const describe = t => `near ${t.town}`;

export function updateTornado(sim, tor, s, dt) {
  const rng = sim.rng; const age = sim.t - tor.start; const ph = age / tor.life;
  if (ph >= 1 || !s || !s.alive || s.intensity < 0.35) { endTornado(sim, tor, s); return; }
  // Motion: travel with the parent storm, gently steered toward the tip of the hook. The heading can only
  // change a little each step, so paths bend in smooth arcs instead of sharp corners. Late in life the
  // circulation slowly drifts left and back into the storm (occlusion), which gives a soft hook at the end.
  const occ = smoothstep((ph - 0.68) / 0.32);
  const [mu, mv] = mesoLocal(s);
  const [hx, hy] = fromLocal(s, mu - occ * s.R * 0.16, mv - occ * s.R * 0.26);
  const mpl = miPerDegLon(tor.lat), sspd = s.spd * (s.spdK || 1);
  const ex = (hx - tor.lon) * mpl, ey = (hy - tor.lat) * 69.05;               // miles to the hook tip
  let px = ex / 0.2, py = ey / 0.2;                                           // close the gap over ~12 min
  const pm = Math.hypot(px, py), cap = sspd * 0.3; if (pm > cap) { px *= cap / pm; py *= cap / pm; }
  const vx = sspd * Math.sin(s.dir * DEG) + px, vy = sspd * Math.cos(s.dir * DEG) + py;
  let want = Math.atan2(vx, vy) / DEG + rng.normal() * 0.8;
  let dd = ((want - tor.dir) % 360 + 540) % 360 - 180;
  const turn = 1.6 * (dt / 10); dd = clamp(dd, -turn, turn);                   // max ~10° per minute
  tor.dir += dd;
  tor.spd += (Math.hypot(vx, vy) * (ph > 0.85 ? 0.8 : 1) - tor.spd) * 0.1 * (dt / 10);
  const mi = tor.spd * dt / 3600;
  [tor.lon, tor.lat] = offsetMiles(tor.lon, tor.lat, mi * Math.sin(tor.dir * DEG), mi * Math.cos(tor.dir * DEG));
  const env = Math.pow(Math.sin(Math.PI * clamp(ph, 0, 1)), 0.6);
  tor.wind = Math.round(65 + (tor.peak - 65) * env * (0.93 + 0.07 * Math.sin(age / 50)));
  tor.width = Math.round(tor.maxWidth * (0.15 + 0.85 * Math.pow(Math.sin(Math.PI * clamp(ph, 0, 1)), 0.5)));
  tor.maxWind = Math.max(tor.maxWind, tor.wind);
  tor.pathMi += mi;
  // structures hit: density from nearby towns
  let dens = 0.6;
  for (const c of GEO.cities) {
    if (Math.abs(c.lat - tor.lat) > 0.3) continue;
    const d = distMi(tor.lon, tor.lat, c.lon, c.lat); const r = c.tier === 1 ? 9 : c.tier === 2 ? 4 : 1.6;
    if (d < r * 3) dens += (c.tier === 1 ? 260 : c.tier === 2 ? 120 : 45) * Math.exp(-(d * d) / (r * r));
  }
  const exp = mi * (tor.width / 1760) * dens * 3.2;
  const hits = Math.floor(exp + rng()); tor.buildings += hits;
  if (tor.wind > 165) tor.destroyed += Math.floor(hits * 0.35 + rng() * 0.6);
  else if (tor.wind > 135) tor.destroyed += Math.floor(hits * 0.12 + rng() * 0.3);
  if (rng() < mi * 0.35) tor.roads++;
  tor.town = nearTown(tor.lon, tor.lat);
  tor.track.push([+tor.lon.toFixed(4), +tor.lat.toFixed(4), sim.t, tor.wind, tor.width]);
}

export function dmgEF(t) { return efFromWind(t.maxWind * t.dmgFactor); }

export function endTornado(sim, tor, s) {
  if (!tor.active) return;
  tor.active = false; tor.end = sim.t;
  if (s) { s.tornadoId = null; s.cooldown = sim.t + sim.rng.range(600, 1800); s.meso *= 0.55; }
  tor.survey = makeSurvey(sim, tor);
  sim.log('LIFTED', `Tornado ${tor.id} lifted near ${tor.town} after ${tor.pathMi.toFixed(1)} mi · rated ${EF_LABEL(tor.survey.ef)}`, { tornado: tor.id });
}

const DI = [
  ['Trees', ['branches broken', 'large limbs snapped', 'trunks snapped', 'trees debarked', 'trees debarked and stubbed', 'complete debarking']],
  ['Single-family homes', ['shingles lost', 'roof decking removed', 'roof torn off', 'exterior walls collapsed', 'house leveled', 'slab swept clean']],
  ['Manufactured homes', ['skirting removed', 'home shifted off blocks', 'home rolled', 'home destroyed', 'home destroyed', 'home destroyed']],
  ['Barns and outbuildings', ['doors blown in', 'roof panels lost', 'barn collapsed', 'barn swept away', 'barn swept away', 'barn swept away']],
  ['Transmission lines', ['wires down', 'wooden poles leaning', 'wooden poles snapped', 'steel towers bent', 'steel towers collapsed', 'towers crumpled']],
  ['Cars and pickups', ['windows broken', 'vehicles pushed', 'vehicles rolled', 'cars thrown 50+ yards', 'cars thrown 100+ yards and mangled', 'vehicles unrecognisable']],
  ['Metal buildings', ['panels peeled', 'doors buckled', 'walls collapsed', 'frame twisted', 'building leveled', 'building swept away']],
  ['Grain bins', ['bins dented', 'bins toppled', 'bins collapsed', 'bins thrown', 'bins thrown and crushed', 'bins thrown and crushed']],
];
const NOTABLE = [
  'An intercept vehicle measured winds of {w} mph {d} yd from the center.',
  'A pumpjack was torn from its base and rolled {n} yards.',
  'A horse barn and its arena were swept away.',
  'A cotton gin lost its roof and module yard.',
  'A stretch of asphalt was partially scoured from the roadway.',
  'Debris was found {m} miles downstream.',
  'A church steeple was toppled onto the street.',
  'A row of center-pivot irrigation systems was overturned.',
];

export function makeSurvey(sim, t) {
  const rng = mulberry32((sim.scenario.seed ^ Number(t.id.slice(1)) * 7919) >>> 0);
  const ef = dmgEF(t);
  const kinds = DI.slice().sort(() => rng() - 0.5).slice(0, ef >= 3 ? 4 : 3).map(([k, levels]) => {
    const e = Math.max(0, Math.min(5, ef - (rng() < 0.4 ? 1 : 0) - (rng() < 0.15 ? 1 : 0)));
    return { ef: e, text: `${k}: ${levels[e]}` };
  }).sort((a, b) => b.ef - a.ef);
  const notes = [];
  if (ef >= 2) notes.push(NOTABLE.sort(() => rng() - 0.5).slice(0, ef >= 4 ? 3 : 2).map(s => s.replace('{w}', Math.round(t.maxWind * rng.range(0.55, 0.8))).replace('{d}', Math.round(rng.range(150, 600))).replace('{n}', Math.round(rng.range(80, 500))).replace('{m}', rng.range(8, 40).toFixed(0))));
  const cost = (t.buildings * rng.range(40, 140) + t.destroyed * rng.range(150, 420)) * 1000 + t.pathMi * 20000;
  return {
    ef, peakWind: Math.round(t.maxWind * t.dmgFactor), pathMi: +t.pathMi.toFixed(1), widest: t.maxWidth,
    start: t.start, end: t.end, damaged: t.buildings, destroyed: t.destroyed,
    cost, power: Math.round(t.buildings * rng.range(4, 18) + t.pathMi * rng.range(5, 30)),
    ratedBy: kinds[0]?.text.split(':')[0] || 'Trees', indicators: kinds, notes: notes.flat(),
    startTown: nearTown(t.track[0][0], t.track[0][1]), endTown: t.town,
  };
}
