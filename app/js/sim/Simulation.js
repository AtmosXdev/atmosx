// Simulation orchestrator: fixed-step deterministic clock, spawning, and system updates.
import { mulberry32, offsetMiles, DEG, localToUtc, clamp } from '../util/core.js';
import { GEO } from '../geo/geodata.js';
import { generateOutlook, catAt, probAt, sigAt, outlookRisk, outlookBBox } from './outlook.js';
import { pointInPoly, polyBBox } from '../util/core.js';
import { createStorm, updateStorm } from './storms.js';
import { tryGenesis, updateTornado, spawnTornado, endTornado, efFromWind } from './tornadoes.js';
import { autoWarn, expireWarnings, issueWarning, WTYPES, wkey } from './warnings.js';
import { generateStrikes } from './lightning.js';
import { createChasers, updateChasers } from './chasers.js';
import { initWatches, updateWatches } from './watches.js';
import { stormTiming } from './scenario.js';

export const DT = 10; // seconds per tick

export class Simulation {
  constructor(scenario) { this.load(scenario); }

  load(sc) {
    this.scenario = sc;
    this.outlook = sc.outlook || generateOutlook(sc);
    this.reset();
  }

  reset() {
    const sc = this.scenario;
    this.rng = mulberry32(sc.seed);
    this.t = 0; this.acc = 0; this.version = 0;
    this.endT = sc.durationH * 3600;
    this.startUtc = localToUtc(sc.date, sc.start, sc.zone);
    this.storms = []; this.pastStorms = []; this.stormById = new Map(); this.stormSeq = 0;
    this.tornadoes = []; this.tornadoById = new Map(); this.tornadoSeq = 0;
    this.warnings = []; this.shadowWarnings = []; this.warningById = new Map(); this.warningSeq = 0;
    this.strikes = []; this.chasers = []; this.logs = []; this.applied = new Set(); this.reports = [];
    this.geoCities = GEO.cities.filter(c => !c.ca); // US only for warning towns and emergencies
    this.plan = this.makePlan();
    initWatches(this);
    createChasers(this, 6 + sc.risk * 3);
  }

  utc(t = this.t) { return this.startUtc + t * 1000; }
  geoOfficeById(id) { return GEO.offices.find(o => o.id === id); }
  log(kind, text, ref = {}) { this.logs.push({ t: this.t, kind, text, ref, n: this.logs.length }); }

  // Pre-planned storm initiations from the outlook (separate RNG so manual events don't reshuffle the plan)
  makePlan() {
    const sc = this.scenario, o = this.outlook, rng = mulberry32((sc.seed * 2654435761) >>> 0);
    const plan = []; const risk = Math.max(1, outlookRisk(o) || sc.risk);
    // Everything is placed from the outlook as it is now, never from where the scenario started,
    // so a redrawn outlook moves all of the day's weather with it.
    const bb = outlookBBox(o) || (o.tstm && o.tstm.length ? polyBBox(o.tstm.flatMap(c => c.ring)) : null);
    // storms still going from last night (season days start at midnight)
    for (const c of sc.carry || []) {
      const [lon, lat, type, life, dir, spd, maxI, sev, tp, age] = c;
      plan.push({ t: 0, lon, lat, type, life, age0: age || 0, tp: tp ?? 0, sig: 0, sev: !!sev, dir, spd, maxI, carried: true });
    }
    if (!bb) return plan;
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    const n = Math.round((5 + risk * 4.5) * sc.stormScale);
    const qlcs = /QLCS/.test(sc.setup);
    const dir = sc.motion.dir, spd = sc.motion.spd;
    const sampleSpot = () => {
      let best = null, bw = 0;
      for (let k = 0; k < 40; k++) {
        const lon = rng.range(bb[0], bb[2]), lat = rng.range(bb[1], bb[3]); const c = catAt(o, lon, lat);
        if (!c) continue; const w = c * c * rng();
        if (w > bw) { bw = w; best = [lon, lat]; }
      }
      if (best) return best;
      const top = o.categorical.slice().sort((a, b) => b.level - a.level)[0];          // tiny areas: use the middle of the highest risk
      if (top) { const b = polyBBox(top.ring); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; }
      return [cx, cy];
    };
    const addStorm = (t, lon, lat, type, life, extra) => {
      // shift upstream so the mature phase crosses the sampled spot
      const back = spd * life / 3600 * 0.42;
      const [x, y] = offsetMiles(lon, lat, -back * Math.sin(dir * DEG), -back * Math.cos(dir * DEG));
      const tp = clamp(probAt(o, 'tornado', lon, lat) / (sc.season ? 11 : 22) + sigAt(o, 'tornado', lon, lat) * 0.18 + rng.range(-0.12, 0.18), 0.02, 1.25);
      const e = { t: Math.round(t / DT) * DT, lon: x, lat: y, type, life, tp, sev: sevAt(lon, lat, type === 'supercell' ? 0.2 : 0), sig: sigAt(o, 'tornado', lon, lat), dir: dir + rng.range(-10, 10), spd: spd * rng.range(0.85, 1.12), maxI: rng.range(0.7, 1) };
      plan.push(Object.assign(e, extra || {}));
    };
    // share of storms that can become severe, by the categorical risk where they form
    const sevRng = mulberry32((sc.seed ^ 0x5e7e1d) >>> 0), SEV_P = [0, 0.07, 0.17, 0.36, 0.58, 0.42];
    const sevAt = (lon, lat, k = 0) => sevRng() < Math.min(0.95, SEV_P[catAt(o, lon, lat)] + k);
    // ---- when storms fire: a different time every day (see stormTiming) ----
    const T = stormTiming(sc), H = 3600, endT = this.endT;
    const atH = h => (h - T.startH) * H;                                  // local clock hour -> sim seconds
    const clampT = t => clamp(t, 0, endT - 1800);
    const t0 = atH(T.initH), win = T.win * H;
    const severeDay = outlookRisk(o) > 0;   // no risk areas: only ordinary thunderstorms
    if (!severeDay) { /* nothing severe planned */ } else if (qlcs) {
      // one continuous squall line: members along a gently curved, wavy line that bows as members run at different speeds
      const tq = t0 + rng.range(0, 2400), k = 12 + Math.round(risk * 2);
      const [cx, cy] = sampleSpot(); const perp = dir - 90; const curve = rng.range(-0.0016, 0.0016);
      const ph1 = rng.range(0, 6.3), ph2 = rng.range(0, 6.3); let wig = 0; const life = rng.range(15000, 21000), lspd = spd * rng.range(1.0, 1.15);
      for (let i = 0; i < k; i++) {
        const along = (i - (k - 1) / 2) * rng.range(8.5, 10.5);
        wig = wig * 0.6 + rng.range(-1.2, 1.2);
        const fwd = curve * along * along + wig;                // bend + small random waviness
        const [ax, ay] = offsetMiles(cx, cy, along * Math.sin(perp * DEG), along * Math.cos(perp * DEG));
        const [x, y] = offsetMiles(ax, ay, fwd * Math.sin(dir * DEG), fwd * Math.cos(dir * DEG));
        const spdK = 1 + 0.075 * Math.sin(i * 0.45 + ph1) + 0.02 * Math.sin(i * 0.9 + ph2); // long, smooth bows
        addStorm(clampT(tq + rng.range(-200, 200)), x, y, 'line', life, { group: 'L1', gi: i, spdK, dir, spd: lspd });
      }
      for (let i = 0; i < Math.round(n * 0.35); i++) { const [x, y] = sampleSpot(); addStorm(clampT(t0 + rng.range(-1800, win * 0.7)), x, y, 'supercell', rng.range(5400, 11000)); }
    } else {
      for (let i = 0; i < n; i++) {
        const [x, y] = sampleSpot();
        const t = clampT(t0 + Math.pow(rng(), 1.35) * win);
        addStorm(t, x, y, rng() < (/Dryline|Warm|Discrete/.test(sc.setup) ? 0.85 : 0.6) ? 'supercell' : 'multicell', rng.range(5400, 13000));
      }
    }
    // ---- ordinary storms inside the risk areas (most never reach severe) ----
    const nOrd = Math.round((9 + risk * 8) * sc.stormScale);
    for (let i = 0; severeDay && i < nOrd; i++) {
      let pt = null;
      for (let k = 0; k < 40 && !pt; k++) { const lon = rng.range(bb[0], bb[2]), lat = rng.range(bb[1], bb[3]); const c = catAt(o, lon, lat); if (c && rng() < c / 5 + 0.2) pt = [lon, lat]; }
      if (!pt) continue;
      const ty = rng() < 0.45 ? 'multicell' : 'pulse';
      addStorm(clampT(t0 - 3600 + rng() * (win + 5400)), pt[0], pt[1], ty, ty === 'pulse' ? rng.range(2700, 5400) : rng.range(4200, 8400), { spd: spd * rng.range(0.6, 0.95), dir: dir + rng.range(-25, 25), tp: 0, sev: sevRng() < SEV_P[catAt(o, pt[0], pt[1])] * 0.3 });
    }
    // ---- after dark: a second round of storms on some days (nocturnal supercells, clusters, lines) ----
    if (severeDay && T.night) {
      const k = Math.round((4 + risk * 2.5) * sc.stormScale), n0 = Math.max(T.initH + 2, 20.3);
      for (let i = 0; i < k; i++) {
        const [x, y] = sampleSpot(); const h = n0 + rng() * Math.max(0.5, T.endH - n0 - 0.8);
        const sup = rng() < 0.45;
        addStorm(clampT(atH(h)), x, y, sup ? 'supercell' : 'multicell', rng.range(4800, 10000), { night: true });
        const e = plan.at(-1); e.tp *= 0.75; e.spd *= rng.range(1, 1.15);
      }
    }
    // ---- early morning: a few elevated storms (mostly hail, rarely severe) ----
    if (T.morning) {
      const k = Math.round(rng.range(3, 8) * sc.stormScale);
      for (let i = 0; i < k; i++) { const [x, y] = sampleSpot(); addStorm(clampT(atH(rng.range(4, 9))), x, y, rng() < 0.6 ? 'multicell' : 'pulse', rng.range(3600, 7200), { tp: 0, sig: 0, sev: sevRng() < 0.15 }); }
    }
    // ---- other weather: scattered pop-up storms and/or large areas of light rain ----
    let bg = sc.background || 'auto';
    if (bg === 'auto') { const r = rng(); bg = qlcs || /Cold/.test(sc.setup) ? (r < 0.55 ? 'both' : 'scattered') : (r < 0.7 ? 'scattered' : 'both'); }
    const rx = cx, ry = cy;
    if (bg !== 'none' && bg !== 'rain') {
      // pop-up storms form inside the TSTM (general thunderstorm) areas, in clusters, mostly in the afternoon
      // an empty TSTM list means none (the user cleared it); only outlooks saved before TSTM existed get one made,
      // and that one is centered on the current risk areas
      const tst = Array.isArray(o.tstm) ? o.tstm : generateOutlook({ ...sc, region: { ...sc.region, lon: cx, lat: cy } }).tstm;
      const areas = tst.map(c => ({ ring: c.ring, bb: polyBBox(c.ring) }));
      const sqmi = a => (a.bb[2] - a.bb[0]) * 55 * (a.bb[3] - a.bb[1]) * 69 * 0.7;
      for (const ar of areas) {
        const zones = Math.max(1, Math.round(sqmi(ar) / 140000));
        for (let z = 0; z < zones; z++) {
          let zx = 0, zy = 0;
          for (let k = 0; k < 40; k++) { zx = rng.range(ar.bb[0], ar.bb[2]); zy = rng.range(ar.bb[1], ar.bb[3]); if (pointInPoly(zx, zy, ar.ring)) break; }
          const m = Math.round(rng.range(14, 30) * sc.stormScale), peak = atH(clamp(T.initH + rng.range(-2, 2.5), 12, 19.5)), zr = rng.range(0.6, 1.5);
          for (let i = 0; i < m; i++) {
            const x = zx + rng.normal() * zr, y = zy + rng.normal() * zr * 0.7;
            if (!pointInPoly(x, y, ar.ring)) continue;
            plan.push({ t: Math.round(clampT(peak + rng.normal() * 2.2 * H) / DT) * DT, lon: x, lat: y, type: 'pulse', life: rng.range(2400, 5400), tp: 0, sig: 0, sev: sevAt(x, y) && sevRng() < 0.4,
              dir: dir + rng.range(-35, 35), spd: spd * rng.range(0.35, 0.7), maxI: rng.range(0.6, 1) });
          }
        }
      }
    }
    if (bg === 'rain' || bg === 'both') {
      const m = rng() < 0.4 ? 2 : 1;
      for (let i = 0; i < m; i++) {
        const back = rng.range(120, 220), left = rng.range(60, 200) * (i ? -0.6 : 1);
        const [x0, y0] = offsetMiles(rx, ry, -back * Math.sin(dir * DEG), -back * Math.cos(dir * DEG));
        const [x, y] = offsetMiles(x0, y0, -left * Math.sin((dir + 90) * DEG), -left * Math.cos((dir + 90) * DEG));
        plan.push({ t: 0, lon: x, lat: y, type: 'stratiform', life: this.endT + 7200, tp: 0, sig: 0, dir: dir + rng.range(-20, 20), spd: spd * rng.range(0.35, 0.6), maxI: 1 });
      }
    }
    plan.sort((a, b) => a.t - b.t);
    return plan;
  }

  // ---- manual events ----
  addEvent(ev) {
    ev = { ...ev, t: this.t, id: ev.id || `E${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}` };
    this.scenario.events.push(ev);
    this.applyEvent(ev);
    return ev;
  }
  applyEvent(ev) {
    if (this.applied.has(ev.id)) return; this.applied.add(ev.id);
    if (ev.kind === 'storm') {
      const small = ev.sev === false;   // "non-severe" spawns: ordinary storms that never reach warning strength
      const s = createStorm(this, { t: this.t, lon: ev.lon, lat: ev.lat, type: ev.type || 'supercell', dir: this.scenario.motion.dir + (small ? (Math.random() - 0.5) * 30 : 0), spd: this.scenario.motion.spd * (small ? 0.7 : 1), tp: small ? 0 : ev.tp ?? 0.8, maxI: small ? 0.62 + Math.random() * 0.1 : 0.95, manual: true, sev: !small, life: ev.life || (small ? (ev.type === 'pulse' ? 3600 : 6000) : 9000) });
      this.addStormObj(s); this.log('STORM', `New ${small ? 'non-severe ' : ''}${s.type} ${s.id} initiated (manual)`, { storm: s.id });
    } else if (ev.kind === 'warning') {
      issueWarning(this, { type: ev.type, tag: ev.tag, poly: ev.poly, durSec: (ev.durMin || 30) * 60, desc: ev.desc, office: ev.office, manual: true, stormId: ev.stormId || null, ownerOffice: ev.ownerOffice || null, remote: ev.remote || null });
    } else if (ev.kind === 'tornado') {
      const s = this.stormById.get(ev.stormId); if (s && s.alive && !s.tornadoId) { s.meso = Math.max(s.meso, 0.8); spawnTornado(this, s, ev.ef); }
    } else if (ev.kind === 'cancel') {
      const w = this.warningById.get(ev.warning); if (w && w.status === 'active') { w.status = 'cancelled'; w.ended = this.t; }
    }
  }
  addStormObj(s) { this.storms.push(s); this.stormById.set(s.id, s); }

  // ---- stepping ----
  advance(simSeconds) {
    this.acc += simSeconds; let n = 0;
    while (this.acc >= DT && this.t < this.endT && n < 400) { this.tick(); this.acc -= DT; n++; }
    if (this.t >= this.endT) this.acc = 0;
    return n;
  }
  runTo(t) { while (this.t < t && this.t < this.endT) this.tick(); this.applyPending(); }
  applyPending() { for (const ev of this.scenario.events) if (ev.t <= this.t && !this.applied.has(ev.id)) this.applyEvent(ev); }
  get done() { return this.t >= this.endT; }

  tick() {
    for (const ev of this.scenario.events) if (ev.t <= this.t && !this.applied.has(ev.id)) this.applyEvent(ev);
    while (this.plan.length && this.plan[0].t <= this.t) {
      const p = this.plan.shift();
      const s = createStorm(this, { ...p, t: this.t }); this.addStormObj(s);
    }
    for (const s of this.storms) updateStorm(this, s, DT);
    for (const s of this.storms) if (s.alive) tryGenesis(this, s, DT);
    for (const tor of this.tornadoes) {
      if (!tor.active) continue;
      updateTornado(this, tor, this.stormById.get(tor.stormId), DT);
      if (tor.active && tor.wind >= 166 && !tor.violentLogged) { tor.violentLogged = true; this.log('VIOLENT', `Violent tornado on the ground · EF${efFromWind(tor.wind)} damage, winds about ${tor.wind} mph · near ${tor.town}`, { tornado: tor.id }); }
    }
    generateStrikes(this, DT);
    updateChasers(this, DT);
    if (this.t % 60 === 0) { if (this.scenario.autoWarn) { autoWarn(this); updateWatches(this); } expireWarnings(this); }
    // storm reports (hail 1"+, wind 58+ mph) — at most one per storm per 15 minutes, like spotter reports
    if (this.t % 900 === 0) for (const s of this.storms) {
      if (!s.alive || s.type === 'stratiform') continue;
      if (s.hail >= 1) this.reports.push({ type: 'hail', t: this.t, lon: +s.lon.toFixed(3), lat: +s.lat.toFixed(3), mag: +s.hail.toFixed(2), storm: s.id });
      if (s.gust >= 58) this.reports.push({ type: 'wind', t: this.t, lon: +s.lon.toFixed(3), lat: +s.lat.toFixed(3), mag: s.gust, storm: s.id });
    }
    // retire dead storms
    if (this.storms.some(s => !s.alive)) {
      for (const s of this.storms) if (!s.alive) { this.pastStorms.push(s); if (s.tornadoId) { const t = this.tornadoById.get(s.tornadoId); if (t) endTornado(this, t, s); } }
      this.storms = this.storms.filter(s => s.alive);
    }
    this.t += DT; this.version++;
  }

  // ---- queries ----
  activeWarnings() { return this.warnings.filter(w => w.status === 'active'); }
  // including the hidden automatic ones in offices run by people (career mode): for anything that must not depend on who plays
  allActiveWarnings() { return [...this.warnings, ...this.shadowWarnings].filter(w => w.status === 'active'); }
  activeTornadoes() { return this.tornadoes.filter(t => t.active); }
  allStorms() { return [...this.storms, ...this.pastStorms]; }
  counts() {
    const a = this.activeWarnings(); const c = { TOR: 0, PDS: 0, TORE: 0, SVR: 0, SMW: 0, FFW: 0, SPS: 0 };
    for (const w of a) {
      if (w.type === 'TOR') { c.TOR++; if (w.tag === 'pds') c.PDS++; if (w.tag === 'emergency') c.TORE++; }
      else c[w.type]++;
    }
    c.ground = this.activeTornadoes().length;
    c.total = this.tornadoes.length;
    return c;
  }
  focus() {
    const a = this.activeWarnings().filter(w => w.type === 'TOR' || w.type === 'SVR');
    if (!a.length) return null;
    a.sort((x, y) => (WTYPES[wkey(y)].rank - WTYPES[wkey(x)].rank) || ((this.tornadoById.get(y.tornadoId)?.wind || 0) - (this.tornadoById.get(x.tornadoId)?.wind || 0)) || y.issued - x.issued);
    const w = a[0]; const s = this.stormById.get(w.stormId); const tor = w.tornadoId ? this.tornadoById.get(w.tornadoId) : null;
    return { warning: w, storm: s, tornado: tor?.active ? tor : null };
  }
  risk() { return outlookRisk(this.outlook); }
}
