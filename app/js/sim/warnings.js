// Warning system: automatic issuance from storms, manual warnings, upgrades, expiry.
import { pointInPoly, distMi, compass, clamp, offsetMiles, DEG, fmtClock } from '../util/core.js';
import { nearestOffice, countiesInPoly, formatCounties, citiesInPoly, describeLocation, nearTown, isWater, waterName, countyAt, countyRing } from '../geo/geodata.js';
import { efFromWind } from './tornadoes.js';
import { catAt, probAt } from './outlook.js';

// Where the storm is right now on the outlook (checked once a minute). Storms you spawn yourself ignore the outlook.
function riskHere(sim, s) {
  if (!sim.outlook || s.manual) return { c: 5, pt: 99 };
  if (s._rkT !== sim.t) { s._rkT = sim.t; s._rk = { c: catAt(sim.outlook, s.lon, s.lat), pt: probAt(sim.outlook, 'tornado', s.lon, s.lat) }; }
  return s._rk;
}
import { inOffice } from '../career/offices.js';

// Career mode: offices run by people. Automatic warnings there are still worked out (so the random
// sequence, and so the weather, stays the same for everyone) but kept hidden: the people issue their own.
export function humanOfficeAt(sim, lon, lat) {
  const c = sim.scenario.career; if (!c || lon == null) return false;
  return (c.offices || []).some(id => inOffice(id, lon, lat));
}

export const WTYPES = {
  emergency: { name: 'Tornado Emergency', short: 'TOR-E', color: '#b14dff', rank: 7 },
  pds: { name: 'PDS Tornado Warning', short: 'PDS', color: '#ff4fc8', rank: 6 },
  observed: { name: 'Observed Tornado Warning', short: 'TOR', color: '#ff2a2a', rank: 5 },
  radar: { name: 'Radar-Indicated Tornado Warning', short: 'TOR', color: '#ff2a2a', rank: 4 },
  SVR: { name: 'Severe Thunderstorm Warning', short: 'SVR', color: '#ffc21a', rank: 3 },
  SMW: { name: 'Special Marine Warning', short: 'SMW', color: '#3ab4ff', rank: 2.5 },
  FFW: { name: 'Flash Flood Warning', short: 'FFW', color: '#1fd27a', rank: 2 },
  SPS: { name: 'Special Weather Statement', short: 'SPS', color: '#e8d7b0', rank: 1 },
};
export const wkey = w => w.type === 'TOR' ? w.tag : w.type;
export const winfo = w => WTYPES[wkey(w)];

// Build an NWS-style polygon extruded along storm motion.
export function buildPolygon(lon, lat, dir, spd, durSec, kind, rng) {
  const big = kind === 'SVR' ? 1.7 : kind === 'FFW' ? 2.0 : kind === 'SPS' ? 1.5 : kind === 'SMW' ? 1.2 : 1;
  const L = clamp(spd * durSec / 3600, 8, 60) + 6;
  const back = 5 * big, bh = rng.range(4.5, 7) * big, fh = rng.range(10, 15) * big;
  const sk = rng.range(-0.18, 0.18);
  const pts = [[-back, -bh], [-back * 0.6, bh * 0.9], [L, fh * (1 + sk)], [L * rng.range(0.96, 1.04), -fh * (1 - sk)]];
  if (rng() < 0.5) pts.push([L * 0.5, -(bh + (fh - bh) * 0.5) - rng.range(0, 2.5)]);
  const sn = Math.sin(dir * DEG), c = Math.cos(dir * DEG);
  return pts.map(([u, v]) => offsetMiles(lon, lat, u * sn + v * c, u * c - v * sn).map(x => +x.toFixed(4)));
}

function hazardText(type, tag, s, tor) {
  const hail = s ? s.hail.toFixed(2).replace(/0$/, '') : '1.00';
  if (type === 'TOR') {
    if (tag === 'emergency') return { hazard: 'Deadly tornado.', source: 'Emergency management and radar confirmed tornado.', impact: 'You are in a life-threatening situation. Flying debris may be deadly to those caught without shelter. Complete destruction is possible.' };
    if (tag === 'pds') return { hazard: 'Damaging tornado.', source: 'Radar confirmed tornado (debris signature).', impact: 'You are in a life-threatening situation. Mobile homes will be destroyed. Considerable damage to homes, businesses and vehicles is likely.' };
    if (tag === 'observed') return { hazard: `Tornado and ${hail} inch hail.`, source: tor?.rainWrapped ? 'Radar confirmed tornado. Tornado is rain-wrapped.' : 'Weather spotters confirmed tornado.', impact: 'Flying debris will be dangerous to those caught without shelter. Mobile homes will be damaged or destroyed.' };
    return { hazard: `Tornado and ${hail} inch hail.`, source: 'Radar indicated rotation.', impact: 'Flying debris will be dangerous to those caught without shelter. Damage to roofs, windows and vehicles will occur.' };
  }
  if (type === 'SVR') return { hazard: `${s ? s.gust : 60} mph wind gusts and ${hail} inch hail.`, source: 'Radar indicated.', impact: 'Hail damage to vehicles is expected. Expect wind damage to roofs, siding and trees.' };
  if (type === 'SMW') {
    const kt = Math.max(34, Math.round((s ? s.gust : 45) * 0.869));
    const ws = s && s.meso > 0.45;
    return { hazard: `${ws ? 'Waterspouts, ' : ''}wind gusts ${kt} knots or greater${s && s.hail >= 0.75 ? `, and ${hail} inch hail` : ''}.`, source: 'Radar indicated.', impact: `Boats in distress may be capsized by high winds and building waves.${ws ? ' Waterspouts can easily overturn boats.' : ''} Move to safe harbor immediately.` };
  }
  if (type === 'FFW') return { hazard: 'Flash flooding caused by thunderstorms.', source: 'Radar indicated. Two to three inches of rain have fallen.', impact: 'Flooding of small creeks and streams, urban areas, highways, streets and underpasses.' };
  return { hazard: `Wind gusts up to 50 mph and pea size hail.`, source: 'Radar indicated.', impact: 'Gusty winds could knock down tree limbs and blow around unsecured objects.' };
}

export function issueWarning(sim, o) {
  const rng = sim.rng; const s = o.stormId ? sim.stormById.get(o.stormId) : null;
  const tor = o.tornadoId ? sim.tornadoById.get(o.tornadoId) : null;
  const dur = o.durSec || (o.type === 'TOR' ? rng.range(30, 45) * 60 : o.type === 'SVR' ? rng.range(45, 60) * 60 : o.type === 'FFW' ? rng.range(150, 210) * 60 : o.type === 'SMW' ? rng.range(30, 60) * 60 : 45 * 60);
  const lon = tor?.active ? tor.lon : s?.lon ?? o.lon, lat = tor?.active ? tor.lat : s?.lat ?? o.lat;
  let poly = o.poly || buildPolygon(lon, lat, s?.dir ?? 60, s?.spd ?? 35, dur, o.type === 'TOR' ? 'TOR' : o.type, rng);
  // flash flood warnings follow county lines: the warning is the county the heavy rain is over
  // (the storm polygon above is still built so the random sequence stays the same)
  let ffCounty = null;
  if (o.type === 'FFW' && !o.poly) { ffCounty = countyAt(lon, lat); const ring = ffCounty && countyRing(ffCounty); if (ring) poly = ring.map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]); }
  const [plon, plat] = poly[0];
  const office = o.office ? (sim.geoOfficeById(o.office) || nearestOffice(plon, plat)) : nearestOffice(lon ?? plon, lat ?? plat);
  const counties = ffCounty ? [ffCounty] : countiesInPoly(poly);
  const w = {
    id: `W${String(++sim.warningSeq).padStart(4, '0')}`, type: o.type, tag: o.type === 'TOR' ? (o.tag || 'radar') : null,
    office: { id: office.id, name: office.name }, agent: o.agent || (1 + (office.id.charCodeAt(0) + office.id.charCodeAt(2)) % 12),
    issued: sim.t, expires: sim.t + dur, poly, stormId: o.stormId || null, tornadoId: o.tornadoId || null,
    counties: o.type === 'SMW' ? `${waterName(lon ?? plon, lat ?? plat)}${counties.length ? ` near ${formatCounties(counties)}` : ''}` : formatCounties(counties), stateList: [...new Set(counties.map(c => c.st))],
    towns: citiesInPoly(poly).slice(0, 8).map(c => c.name), manual: !!o.manual, status: 'active', ownerOffice: o.ownerOffice || null, remote: o.remote || null,
    upgrades: [], note: o.desc || '', loc: lon != null ? describeLocation(lon, lat) : describeLocation(plon, plat),
    motion: s ? `${compass(s.dir)} at ${Math.round(s.spd)} mph` : '', ended: null,
  };
  Object.assign(w, hazardText(w.type, w.tag, s, tor));
  if (!o.manual && humanOfficeAt(sim, lon ?? plon, lat ?? plat)) { w.shadow = true; (sim.shadowWarnings ||= []).push(w); }
  else sim.warnings.push(w);
  sim.warningById.set(w.id, w);
  if (o.manual && sim.scenario.career) return w;   // people's warnings don't take over the automatic tracking
  if (s) { if (w.type === 'TOR') s.warnedTor = w.id; if (w.type === 'SVR') s.warnedSvr = w.id; if (w.type === 'SMW') s.warnedSmw = w.id; }
  if (tor) tor.warningId = w.id;
  if (w.shadow) return w;
  const name = w.type === 'TOR' ? WTYPES[w.tag].name : WTYPES[w.type].name;
  sim.log('NEW', `${name} issued ${fmtClock(sim.utc(), sim.scenario.zone)} until ${fmtClock(sim.utc(w.expires), sim.scenario.zone)} · ${tor?.rainWrapped && w.type === 'TOR' && w.tag !== 'radar' ? 'RAIN-WRAPPED · ' : ''}${w.counties}`, { warning: w.id, kind: wkey(w) });
  return w;
}

export function upgradeWarning(sim, w, tag, why) {
  if (WTYPES[tag].rank <= WTYPES[w.tag].rank) return;
  w.upgrades.push({ t: sim.t, from: w.tag, to: tag }); w.tag = tag;
  const tor = w.tornadoId ? sim.tornadoById.get(w.tornadoId) : null;
  Object.assign(w, hazardText('TOR', tag, sim.stormById.get(w.stormId), tor));
  if (tag === 'emergency') w.emergencyFor = why;
  if (w.shadow) return;
  sim.log(tag === 'emergency' ? 'EMERGENCY' : tag === 'pds' ? 'PDS' : 'UPGRADE',
    tag === 'emergency' ? `TORNADO EMERGENCY for ${why} · ${w.office.id} · ${w.counties}` : `${WTYPES[tag].name} (upgrade of ${w.id}) · ${w.counties}`, { warning: w.id, kind: tag });
}

const inPoly = (w, lon, lat) => pointInPoly(lon, lat, w.poly);
function stillCovers(w, lon, lat, dir, spd, aheadSec) {
  const mi = spd * aheadSec / 3600; const [x, y] = offsetMiles(lon, lat, mi * Math.sin(dir * DEG), mi * Math.cos(dir * DEG));
  return inPoly(w, lon, lat) && inPoly(w, x, y);
}

// Evaluate storms once per sim minute
export function autoWarn(sim) {
  const rng = sim.rng;
  for (const s of sim.storms) {
    if (!s.alive || s.noWarn) continue;
    // over open water (Gulf, ocean, Great Lakes): no severe or tornado warnings, only Special Marine Warnings
    const offshore = isWater(s.lon, s.lat);
    const tor = s.tornadoId ? sim.tornadoById.get(s.tornadoId) : null;
    let wt = s.warnedTor ? sim.warningById.get(s.warnedTor) : null;
    if (wt && wt.status !== 'active') wt = null;
    const px = tor?.active ? tor.lon : s.lon, py = tor?.active ? tor.lat : s.lat;
    const needNewTor = !wt || !stillCovers(wt, px, py, s.dir, s.spd, 240) || wt.expires - sim.t < 300;
    if (tor?.active) {
      const ef = efFromWind(tor.wind);
      let tag = ef >= 3 ? 'pds' : 'observed';
      if (needNewTor && offshore) {
        if (wt) { endWarning(sim, wt, 'cancelled'); wt = null; }  // waterspout: covered by the marine warning
      } else if (needNewTor) {
        if (wt) endWarning(sim, wt, 'replaced');
        wt = issueWarning(sim, { type: 'TOR', tag, stormId: s.id, tornadoId: tor.id });
      } else {
        wt.tornadoId = tor.id; tor.warningId = wt.id;
        if (wt.tag === 'radar') upgradeWarning(sim, wt, 'observed');
        if (ef >= 3 && wt.tag !== 'pds' && wt.tag !== 'emergency') upgradeWarning(sim, wt, 'pds');
      }
      // tornado emergency: violent tornado bearing down on a town
      if (wt && ef >= 4 && wt.tag !== 'emergency') {
        let town = null;
        for (let k = 0; k <= 8 && !town; k++) {
          const mi = tor.spd * k * 150 / 3600;
          const [ax, ay] = offsetMiles(tor.lon, tor.lat, mi * Math.sin(tor.dir * DEG), mi * Math.cos(tor.dir * DEG));
          town = sim.geoCities.find(c => distMi(ax, ay, c.lon, c.lat) < (c.tier === 1 ? 12 : c.tier === 2 ? 8 : 5));
        }
        if (town) upgradeWarning(sim, wt, 'emergency', `${town.name}, ${town.st}`);
      }
    } else if (s.meso > 0.62 && s.intensity > 0.6 && !offshore && riskHere(sim, s).pt > 0) {   // no radar-indicated TOR outside the tornado risk
      if (needNewTor && (!wt || rng() < 0.9)) { if (wt) endWarning(sim, wt, 'replaced'); issueWarning(sim, { type: 'TOR', tag: 'radar', stormId: s.id }); }
    } else if (wt && s.meso < 0.35 && sim.t - wt.issued > 900) {
      endWarning(sim, wt, 'cancelled');
    }
    // Severe thunderstorm
    const anyTor = s.warnedTor && sim.warningById.get(s.warnedTor)?.status === 'active';
    let ws = s.warnedSvr ? sim.warningById.get(s.warnedSvr) : null; if (ws && ws.status !== 'active') ws = null;
    const severe = s.intensity > 0.82 || s.hail >= 1.25 || s.gust >= 60;
    if (offshore && ws && !stillCovers(ws, s.lon, s.lat, s.dir, s.spd, 0)) { endWarning(sim, ws, 'cancelled'); ws = null; }
    if (offshore && ws && sim.t - ws.issued > 600) { endWarning(sim, ws, 'cancelled'); ws = null; } // storm moved offshore
    if (severe && !offshore && !anyTor && riskHere(sim, s).c >= 1 &&   // no SVR outside the risk areas
        !(s.type === 'line' && s.gi % 3 !== 0) && (!ws || !stillCovers(ws, s.lon, s.lat, s.dir, s.spd, 300) || ws.expires - sim.t < 300)) {
      if (ws) endWarning(sim, ws, 'replaced');
      issueWarning(sim, { type: 'SVR', stormId: s.id });
    }
    // Special marine warning: strong storms over (or about to move over) the coastal waters or Great Lakes
    if (s.intensity > 0.45 && (s.gust >= 40 || s.hail >= 0.75 || s.meso > 0.45)) {
      let wet = isWater(s.lon, s.lat);
      for (let k = 1; k <= 3 && !wet; k++) { const mi = s.spd * k * 600 / 3600; const [ax, ay] = offsetMiles(s.lon, s.lat, mi * Math.sin(s.dir * DEG), mi * Math.cos(s.dir * DEG)); wet = isWater(ax, ay); }
      let wm = s.warnedSmw ? sim.warningById.get(s.warnedSmw) : null; if (wm && wm.status !== 'active') wm = null;
      if (wet && (!wm || ((!stillCovers(wm, s.lon, s.lat, s.dir, s.spd, 300) || wm.expires - sim.t < 300) && isWater(s.lon, s.lat)))) {
        if (wm) endWarning(sim, wm, 'replaced');
        issueWarning(sim, { type: 'SMW', stormId: s.id });
      }
    }
    // Special weather statement for strong but sub-severe cells
    if (!s.spsIssued && s.shape.sps && !severe && !anyTor && s.intensity > 0.55 && sim.t - s.born > 900) { s.spsIssued = true; issueWarning(sim, { type: 'SPS', stormId: s.id }); }
    // Flash flood: training / slow or long-lived heavy-rain producers
    if (!s.ffwIssued && sim.t - s.born > 4800 && s.intensity > 0.7 && (s.spd < 32 || s.type === 'line') && rng() < 0.012) { s.ffwIssued = true; issueWarning(sim, { type: 'FFW', stormId: s.id }); }
  }
}

export function endWarning(sim, w, why = 'expired') { if (w.status === 'active') { w.status = why; w.ended = sim.t; } }

export function expireWarnings(sim) {
  for (const w of [...sim.activeWarnings(), ...(sim.shadowWarnings || []).filter(x => x.status === 'active')]) {
    if (sim.t >= w.expires) { endWarning(sim, w, 'expired'); continue; }
    if (w.stormId && !w.manual) { const s = sim.stormById.get(w.stormId); if (!s || !s.alive) endWarning(sim, w, 'cancelled'); }
  }
}
