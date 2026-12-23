// Warning-polygon viewer and tornado-track viewer: every product issued during the scenario.
import { app } from '../app/state.js';
import { MapView } from '../map/MapView.js';
import { drawWarnings, drawTornadoTracks } from '../map/overlays.js';
import { WTYPES, wkey } from '../sim/warnings.js';
import { EF_COLORS, EF_LABEL, dmgEF } from '../sim/tornadoes.js';
import { pointInPoly, polyBBox, esc, fmtClock, fmtDate, distMi } from '../util/core.js';
import { openSurvey } from './survey.js';

// Season mode: warnings and tornado tracks from every earlier day of the season (kept with each finished day)
const EF_WIND = { '-1': 60, 0: 75, 1: 98, 2: 123, 3: 150, 4: 183, 5: 220 };
let seasonCache = { key: '', warns: [], tors: [], days: 0 };
const seasonOn = () => app.gameMode === 'season' && !!app.season && pFilter.season;
function seasonPast() {
  if (!seasonOn()) return { warns: [], tors: [], days: 0 };
  const s = app.season, cur = app.sim?.scenario?.season?.id === s.id ? app.sim.scenario.season.day : -1;
  const done = s.days.filter(d => d.res);
  const key = `${s.id}:${done.length}:${cur}`;
  if (seasonCache.key === key) return seasonCache;
  const warns = [], tors = []; let days = 0;
  for (const d of done) {
    if (d.i === cur) continue; days++;
    (d.res.warn || []).forEach(([k, poly], j) => warns.push({ id: `S${d.i}-${j}`, past: true, type: ['radar', 'observed', 'pds', 'emergency'].includes(k) ? 'TOR' : k, tag: k, poly }));
    (d.res.tracks || []).forEach((t, j) => {
      const track = Array.isArray(t[6]) && t[6].length > 1 ? t[6] : [[t[1], t[2]], [t[3], t[4]]];
      tors.push({ id: `S${d.i}-T${j}`, past: true, day: d.i, track, maxWidth: t[7] || 200, maxWind: EF_WIND[t[0]] ?? 75, dmgFactor: 1, active: false, survey: null });
    });
  }
  seasonCache = { key, warns, tors, days };
  return seasonCache;
}
const allWarnings = () => [...seasonPast().warns, ...app.sim.warnings];

// Earlier season days don't change, so they're drawn once into an offscreen picture and reused.
// While the map moves, that picture is stretched to follow; it's redrawn properly once the map settles.
const layers = {};
function pastLayer(view, ctx, name, dataKey, draw) {
  const L = layers[name] ||= { cv: document.createElement('canvas'), key: null, cx: 0, cy: 0, zoom: 0, moved: 0, last: '' };
  const tr = ctx.getTransform(), cw = ctx.canvas.width, ch = ctx.canvas.height, now = performance.now();
  const vk = `${view.cx},${view.cy},${view.zoom},${cw},${ch}`;
  if (vk !== L.last) { L.last = vk; L.moved = now; }
  const fresh = L.key === dataKey + '|' + cw + 'x' + ch;
  const same = fresh && L.cx === view.cx && L.cy === view.cy && L.zoom === view.zoom;
  if (!same && (!fresh || now - L.moved > 160)) {
    if (L.cv.width !== cw || L.cv.height !== ch) { L.cv.width = cw; L.cv.height = ch; }
    const g = L.cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cw, ch); g.setTransform(tr);
    draw(g); L.key = dataKey + '|' + cw + 'x' + ch; L.cx = view.cx; L.cy = view.cy; L.zoom = view.zoom;
  }
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (L.cx === view.cx && L.cy === view.cy && L.zoom === view.zoom) ctx.drawImage(L.cv, 0, 0);
  else {   // stretch the last picture to where it belongs now
    const dpr = tr.a || 1, s = Math.pow(2, view.zoom - L.zoom), W = view.W * dpr, w = cw, h = ch;
    ctx.drawImage(L.cv, w / 2 + (L.cx - view.cx) * W - w / 2 * s, h / 2 + (L.cy - view.cy) * W - h / 2 * s, w * s, h * s);
  }
  ctx.restore();
}
const filterKey = o => Object.entries(o).filter(([, v]) => v).map(([k]) => k).join(',');
const allTornadoes = () => [...seasonPast().tors, ...app.sim.tornadoes];

const $ = id => document.getElementById(id);
let pv, tv; let pSel = null; let fitted = { p: null, t: null };
const pFilter = { season: true, radar: true, observed: true, pds: true, emergency: true, SVR: false, SMW: false, FFW: false, SPS: false, tracks: true };
const tFilter = { '-1': true, 0: true, 1: true, 2: true, 3: true, 4: true, 5: true };

export function initArchiveViews() {
  pv = new MapView($('poly-canvas'), { style: 'polygons' }); pv.showCities = false;
  tv = new MapView($('tracks-canvas'), { style: 'tracks' });
  pv.bus.on('click', (p, [lon, lat]) => {
    const hits = visibleWarnings().filter(w => !w.past && pointInPoly(lon, lat, w.poly));
    hits.sort((a, b) => area(a.poly) - area(b.poly)); pSel = hits[0]?.id || null; inspect();
  });
  tv.bus.on('click', (p, [lon, lat]) => {
    let best = null, bd = 12;
    for (const t of app.sim.tornadoes) for (const q of t.track) { const [x, y] = tv.project(q[0], q[1]); const d = Math.hypot(x - p[0], y - p[1]); if (d < bd) { bd = d; best = t; } }
    if (best) openSurvey(best);
  });
  $('poly-legend').addEventListener('change', e => { pFilter[e.target.dataset.k] = e.target.checked; if (e.target.dataset.k === 'season') fitted.p = fitted.t = null; legendP(); });
  $('tracks-legend').addEventListener('change', e => { const k = e.target.dataset.k; if (k === 'season') { pFilter.season = e.target.checked; fitted.p = fitted.t = null; } else tFilter[k] = e.target.checked; });
  app.bus.on('scenario', () => { fitted = { p: null, t: null }; pSel = null; inspect(); });
}
const area = poly => { const b = polyBBox(poly); return (b[2] - b[0]) * (b[3] - b[1]); };
function visibleWarnings() { return allWarnings().filter(w => pFilter[wkey(w)]); }

function fit(v, key) {
  const sim = app.sim; if (fitted[key] === sim.scenario) return;
  if (v.w < 50) { v.resize(); if (v.w < 50) return; }
  fitted[key] = sim.scenario;
  const pts = key === 'p' ? allWarnings().flatMap(w => w.poly) : allTornadoes().flatMap(t => t.track);
  if (pts.length > 2) { const b = polyBBox(pts.map(p => [p[0], p[1]])); v.fitBounds(b[0] - 1.5, b[1] - 1.2, b[2] + 1.5, b[3] + 1.2, 60); }
  else { const o = sim.scenario.region; v.setView(o.lon, o.lat, 5.6); }
}

let seasonDefaults = false;
export function framePolygons(now) {
  if (app.gameMode === 'season' && !seasonDefaults) { seasonDefaults = true; pFilter.SVR = pFilter.SMW = pFilter.FFW = true; }   // season: show every kind of warning
  const sim = app.sim; if (!pv) return; fit(pv, 'p');
  pv.drawBase(); const ctx = pv.ctx;
  const sp = seasonPast();
  if (sp.days) pastLayer(pv, ctx, 'p', sp.key + '|' + filterKey(pFilter), g => {
    drawWarnings(pv, g, sp.warns.filter(w => pFilter[wkey(w)]), { fill: true, fillAlpha: '18', thin: pv.zoom < 6.5 });
    if (pFilter.tracks) drawTornadoTracks(pv, g, sp.tors, { lw: 1.6 });
  });
  drawWarnings(pv, ctx, app.sim.warnings.filter(w => pFilter[wkey(w)]), { selected: pSel, fill: true, fillAlpha: '18', thin: pv.zoom < 6.5 });
  if (pFilter.tracks) drawTornadoTracks(pv, ctx, app.sim.tornadoes, { lw: 1.6 });
  pv.drawLabels(ctx, {});
  if (now - (pv._lg || 0) > 500) { pv._lg = now; legendP(); const sp = seasonPast(); $('poly-title').textContent = sp.days ? `Season warnings · ${sp.days + 1} days · simulated` : `Every warning polygon · ${fmtDate(sim.utc(), app.zone)}`; }
}
function legendP() {
  const ws = allWarnings(); const n = k => ws.filter(w => wkey(w) === k).length;
  const rows = [['radar', 'Tornado Warnings (radar)'], ['observed', 'Tornado Warnings (observed)'], ['pds', 'PDS'], ['emergency', 'Tornado Emergencies'], ['SVR', 'Severe T-storm Warnings'], ['SMW', 'Special Marine Warnings'], ['FFW', 'Flash Flood Warnings'], ['SPS', 'Special Weather Statements']];
  const total = rows.filter(([k]) => pFilter[k]).reduce((a, [k]) => a + n(k), 0);
  const html = `<h4>${total} warning polygon${total === 1 ? '' : 's'}</h4>${rows.map(([k, l]) => `<label><input type="checkbox" data-k="${k}" ${pFilter[k] ? 'checked' : ''}><i style="background:${WTYPES[k].color}"></i>${n(k)}  ${l}</label>`).join('')}<label><input type="checkbox" data-k="tracks" ${pFilter.tracks ? 'checked' : ''}><i style="background:#fff;height:2px"></i>tornado tracks</label>${seasonToggle()}`;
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
  const all = allTornadoes(); const list = all.filter(t => tFilter[dmgEF(t)]);
  const sp0 = seasonPast(), dot = (g, ts) => { g.save(); g.fillStyle = '#fff'; for (const t of ts) { const [x, y] = tv.project(t.track[0][0], t.track[0][1]); g.beginPath(); g.arc(x, y, tv.zoom > 7 ? 2.6 : 1.6, 0, 7); g.fill(); } g.restore(); };
  if (sp0.days) pastLayer(tv, ctx, 't', sp0.key + '|' + filterKey(tFilter), g => { const ts = sp0.tors.filter(t => tFilter[dmgEF(t)]); drawTornadoTracks(tv, g, ts, { byEF: true, lw: tv.zoom > 7 ? 3 : 2.2 }); dot(g, ts); });
  const cur = app.sim.tornadoes.filter(t => tFilter[dmgEF(t)]);
  drawTornadoTracks(tv, ctx, cur, { byEF: true, lw: tv.zoom > 7 ? 3 : 2.2 });
  ctx.save(); ctx.fillStyle = '#fff'; for (const t of cur) { const [x, y] = tv.project(t.track[0][0], t.track[0][1]); ctx.beginPath(); ctx.arc(x, y, tv.zoom > 7 ? 2.6 : 1.6, 0, 7); ctx.fill(); } ctx.restore();
  tv.drawLabels(ctx, {});
  if (now - (tv._lg || 0) > 500) {
    tv._lg = now;
    const cnt = [-1, 0, 1, 2, 3, 4, 5].map(e => [e, all.filter(t => dmgEF(t) === e).length]).filter(([e, n]) => n || e >= 0 && e <= 4);
    const sp = seasonPast();
    const html = `<h4>${sp.days ? `Whole season (${sp.days + 1} days)` : fmtDate(sim.utc(), app.zone)} · ${all.length.toLocaleString()} tornado${all.length === 1 ? '' : 'es'}</h4>${cnt.map(([e, n]) => `<label><input type="checkbox" data-k="${e}" ${tFilter[e] ? 'checked' : ''}><i style="background:${e < 0 ? '#a0a6ad' : EF_COLORS[e]};height:4px"></i>${EF_LABEL(e)}  (${n})</label>`).join('')}${seasonToggle()}`;
    const el = $('tracks-legend'); if (el._h !== html) { el.innerHTML = html; el._h = html; }
    $('tracks-title').textContent = sp.days ? `Season tornado tracks · ${sp.days + 1} days · simulated` : `Every tornado track · ${sim.scenario.name}`;
  }
}
const seasonToggle = () => app.gameMode === 'season' && app.season ? `<label class="sea"><input type="checkbox" data-k="season" ${pFilter.season ? 'checked' : ''}>Whole season (every day so far)</label>` : '';
export const archiveViews = () => ({ pv, tv });
