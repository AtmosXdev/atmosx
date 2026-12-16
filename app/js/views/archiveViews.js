// Warning-polygon viewer and tornado-track viewer: every product issued during the scenario.
import { app } from '../app/state.js';
import { MapView } from '../map/MapView.js';
import { drawWarnings, drawTornadoTracks } from '../map/overlays.js';
import { WTYPES, wkey } from '../sim/warnings.js';
import { EF_COLORS, EF_LABEL, dmgEF } from '../sim/tornadoes.js';
import { pointInPoly, polyBBox, esc, fmtClock, fmtDate, distMi } from '../util/core.js';
import { openSurvey } from './survey.js';

const $ = id => document.getElementById(id);
let pv, tv; let pSel = null; let fitted = { p: null, t: null };
const pFilter = { radar: true, observed: true, pds: true, emergency: true, SVR: false, SMW: false, FFW: false, SPS: false, tracks: true };
const tFilter = { '-1': true, 0: true, 1: true, 2: true, 3: true, 4: true, 5: true };

export function initArchiveViews() {
  pv = new MapView($('poly-canvas'), { style: 'polygons' }); pv.showCities = false;
  tv = new MapView($('tracks-canvas'), { style: 'tracks' });
  pv.bus.on('click', (p, [lon, lat]) => {
    const hits = visibleWarnings().filter(w => pointInPoly(lon, lat, w.poly));
    hits.sort((a, b) => area(a.poly) - area(b.poly)); pSel = hits[0]?.id || null; inspect();
  });
  tv.bus.on('click', (p, [lon, lat]) => {
    let best = null, bd = 12;
    for (const t of app.sim.tornadoes) for (const q of t.track) { const [x, y] = tv.project(q[0], q[1]); const d = Math.hypot(x - p[0], y - p[1]); if (d < bd) { bd = d; best = t; } }
    if (best) openSurvey(best);
  });
  $('poly-legend').addEventListener('change', e => { pFilter[e.target.dataset.k] = e.target.checked; legendP(); });
  $('tracks-legend').addEventListener('change', e => { tFilter[e.target.dataset.k] = e.target.checked; });
  app.bus.on('scenario', () => { fitted = { p: null, t: null }; pSel = null; inspect(); });
}
const area = poly => { const b = polyBBox(poly); return (b[2] - b[0]) * (b[3] - b[1]); };
function visibleWarnings() { return app.sim.warnings.filter(w => pFilter[wkey(w)]); }

function fit(v, key) {
  const sim = app.sim; if (fitted[key] === sim.scenario) return;
  if (v.w < 50) { v.resize(); if (v.w < 50) return; }
  fitted[key] = sim.scenario;
  const pts = key === 'p' ? sim.warnings.flatMap(w => w.poly) : sim.tornadoes.flatMap(t => t.track);
  if (pts.length > 2) { const b = polyBBox(pts.map(p => [p[0], p[1]])); v.fitBounds(b[0] - 1.5, b[1] - 1.2, b[2] + 1.5, b[3] + 1.2, 60); }
  else { const o = sim.scenario.region; v.setView(o.lon, o.lat, 5.6); }
}

export function framePolygons(now) {
  const sim = app.sim; if (!pv) return; fit(pv, 'p');
  pv.drawBase(); const ctx = pv.ctx;
  drawWarnings(pv, ctx, visibleWarnings(), { selected: pSel, fill: true, fillAlpha: '18', thin: pv.zoom < 6.5 });
  if (pFilter.tracks) drawTornadoTracks(pv, ctx, sim.tornadoes, { lw: 1.6 });
  pv.drawLabels(ctx, {});
  if (now - (pv._lg || 0) > 500) { pv._lg = now; legendP(); $('poly-title').textContent = `Every warning polygon · ${fmtDate(sim.utc(), app.zone)}`; }
}
function legendP() {
  const ws = app.sim.warnings; const n = k => ws.filter(w => wkey(w) === k).length;
  const rows = [['radar', 'Tornado Warnings (radar)'], ['observed', 'Tornado Warnings (observed)'], ['pds', 'PDS'], ['emergency', 'Tornado Emergencies'], ['SVR', 'Severe T-storm Warnings'], ['SMW', 'Special Marine Warnings'], ['FFW', 'Flash Flood Warnings'], ['SPS', 'Special Weather Statements']];
  const total = rows.filter(([k]) => pFilter[k]).reduce((a, [k]) => a + n(k), 0);
  const html = `<h4>${total} warning polygon${total === 1 ? '' : 's'}</h4>${rows.map(([k, l]) => `<label><input type="checkbox" data-k="${k}" ${pFilter[k] ? 'checked' : ''}><i style="background:${WTYPES[k].color}"></i>${n(k)}  ${l}</label>`).join('')}<label><input type="checkbox" data-k="tracks" ${pFilter.tracks ? 'checked' : ''}><i style="background:#fff;height:2px"></i>tornado tracks</label>`;
  const el = $('poly-legend'); if (el._h !== html) { el.innerHTML = html; el._h = html; }
}
function inspect() {
  const el = $('poly-inspect'); const w = pSel && app.sim.warningById.get(pSel);
  if (!w) { el.hidden = true; return; }
  const sim = app.sim, info = WTYPES[wkey(w)], z = app.zone;
  el.hidden = false; el.style.borderLeft = `6px solid ${info.color}`;
  el.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px"><h2>${esc(info.name)}</h2><button class="btn" id="pi-x">Close</button></div>
    <p class="note">${w.id} · SIMULATED · ${w.manual ? 'manual' : 'automatic'} · ${w.status}</p>
    <div class="kv"><span>Office</span><b>${w.office.id} · ${esc(w.office.name)} · Agent ${w.agent}</b><span>Issued</span><b>${fmtClock(sim.utc(w.issued), z)}</b><span>Expires</span><b>${fmtClock(sim.utc(w.expires), z)}</b>
    <span>Counties</span><b>${esc(w.counties)}</b><span>Location</span><b>${esc(w.loc)}</b><span>Hazard</span><b>${esc(w.hazard)}</b><span>Source</span><b>${esc(w.source)}</b>
    ${w.tornadoId ? `<span>Tornado</span><b>${w.tornadoId}</b>` : ''}${w.upgrades.length ? `<span>Upgrades</span><b>${w.upgrades.map(u => WTYPES[u.to].short).join(' → ')}</b>` : ''}</div>
    ${w.towns.length ? `<p class="note">Includes ${esc(w.towns.join(', '))}</p>` : ''}`;
  $('pi-x').onclick = () => { pSel = null; inspect(); };
}

export function frameTracks(now) {
  const sim = app.sim; if (!tv) return; fit(tv, 't');
  tv.drawBase(); const ctx = tv.ctx;
  const list = sim.tornadoes.filter(t => tFilter[dmgEF(t)]);
  drawTornadoTracks(tv, ctx, list, { byEF: true, lw: tv.zoom > 7 ? 3 : 2.2 });
  ctx.save(); ctx.fillStyle = '#fff'; for (const t of list) { const [x, y] = tv.project(t.track[0][0], t.track[0][1]); ctx.beginPath(); ctx.arc(x, y, tv.zoom > 7 ? 2.6 : 1.6, 0, 7); ctx.fill(); } ctx.restore();
  tv.drawLabels(ctx, {});
  if (now - (tv._lg || 0) > 500) {
    tv._lg = now;
    const cnt = [-1, 0, 1, 2, 3, 4, 5].map(e => [e, sim.tornadoes.filter(t => dmgEF(t) === e).length]).filter(([e, n]) => n || e >= 0 && e <= 4);
    const html = `<h4>${fmtDate(sim.utc(), app.zone)} · ${sim.tornadoes.length.toLocaleString()} tornado${sim.tornadoes.length === 1 ? '' : 'es'}</h4>${cnt.map(([e, n]) => `<label><input type="checkbox" data-k="${e}" ${tFilter[e] ? 'checked' : ''}><i style="background:${e < 0 ? '#a0a6ad' : EF_COLORS[e]};height:4px"></i>${EF_LABEL(e)}  (${n})</label>`).join('')}`;
    const el = $('tracks-legend'); if (el._h !== html) { el.innerHTML = html; el._h = html; }
    $('tracks-title').textContent = `Every tornado track · ${sim.scenario.name}`;
  }
}
export const archiveViews = () => ({ pv, tv });
