// Streamer mode: a clean broadcast view for OBS, an automatic camera that follows the most important
// storm, and big on-screen pop-ups for new tornado warnings. Everything stays labeled as simulated.
import { app } from '../app/state.js';
import { prefs } from './storage.js';
import { mercX, mercY } from '../map/MapView.js';
import { mesoPos } from '../sim/storms.js';
import { efFromWind } from '../sim/tornadoes.js';
import { outlookBBox, CAT_COLORS } from '../sim/outlook.js';
import { makeModel, drawProduct, rampOf, PRODUCTS } from '../career/models.js';
import { nearTown } from '../geo/geodata.js';
import { miPerDegLon, clamp } from '../util/core.js';
import { esc } from '../util/core.js';

const $ = id => document.getElementById(id);
export const streamer = { on: false, cam: true, alerts: true, ...(prefs.get().streamer || {}), on: false };
const savePrefs = () => prefs.set({ streamer: { cam: streamer.cam, alerts: streamer.alerts } });

// ---------------- on / off ----------------
let hooks = {};
export function initStreamer(h) {
  hooks = h;   // { go, setFollow, closeOps, view }
  const wrap = $('radar-wrap');
  wrap.insertAdjacentHTML('beforeend', `
    <div id="sm-alerts" class="sm-alerts"></div>
    <div id="sm-brief" class="sm-brief" hidden></div>
    <button id="sm-exit" class="sm-exit" hidden title="Leave streamer mode (Esc)">✕ Exit streamer mode</button>`);
  wrap.querySelector('.tl').insertAdjacentHTML('beforeend', '<div id="sm-cam" class="sm-cam" hidden></div>');
  $('sm-exit').onclick = () => setStreamer(false);
  let hideT = 0;
  window.addEventListener('mousemove', () => {
    if (!streamer.on) return; const b = $('sm-exit'); b.classList.add('show'); document.body.classList.add('sm-mouse');
    clearTimeout(hideT); hideT = setTimeout(() => { b.classList.remove('show'); document.body.classList.remove('sm-mouse'); }, 2200);
  });
  window.addEventListener('keydown', e => {
    const tag = e.target.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (streamer.on && e.key === 'Escape') { e.stopImmediatePropagation(); setStreamer(false); }
    else if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !hooks.menuOpen?.()) { e.stopImmediatePropagation(); setStreamer(!streamer.on); }
  }, true);
  hooks.view.bus.on('userpan', () => { if (streamer.on) camHoldUntil = performance.now() + 20000; });
}
export function setStreamer(on) {
  streamer.on = on; document.body.classList.toggle('streamer', on);
  $('sm-exit').hidden = !on; $('sm-cam').hidden = !(on && streamer.cam);
  if (on) {
    hooks.closeOps?.(); hooks.go?.('radar'); if (streamer.cam) hooks.setFollow?.(false);
    cam.key = null; cam.since = 0; camHoldUntil = 0; logIdx = -1;
    flashHelp();
  } else { $('sm-alerts').innerHTML = ''; queue.length = 0; showing = null; setBrief(null); tour = null; }
  setTimeout(() => window.dispatchEvent(new Event('resize')), 30);
}
export function setStreamerOpt(k, v) { streamer[k] = v; savePrefs(); if (k === 'cam') $('sm-cam').hidden = !(streamer.on && v); }
function flashHelp() {
  const el = document.createElement('div'); el.className = 'sm-help';
  el.innerHTML = '<b>Streamer mode</b> · Space play/pause · B or Esc to leave · move the mouse for the exit button';
  $('radar-wrap').appendChild(el); setTimeout(() => el.remove(), 4500);
}

// ---------------- automatic camera ("director") ----------------
// Picks what to show: a tornado up close (so the damage path shows), then warned storms; with no
// warnings it tours random storms and rain; with nothing going on it runs a weather briefing (the
// outlook and the atmosphere maps). It holds each shot for a while and glides smoothly between them.
const cam = { key: null, since: 0, label: '' };
let camHoldUntil = 0, lastNow = 0, tour = null, tourCount = 0, recent = [], briefIdx = 0;
export const director = { overlay: null };   // what the radar view draws under the radar (outlook / atmosphere map)
const BRIEF = ['outlook', 'cape', 'shear', 'srh', 'dew', 'stp'];
const BRIEF_TXT = {
  outlook: ['Today\'s outlook', 'Where severe storms are expected today, from general thunderstorms up to high risk.'],
  cape: ['Instability (CAPE)', 'Storm fuel. The more energy, the stronger the updrafts can get.'],
  shear: ['Wind shear (0–6 km)', 'How much the wind changes with height. 40+ kt helps storms organize and rotate.'],
  srh: ['Low-level spin (helicity)', 'Spin near the ground that storms can tap into. 150+ favors tornadoes.'],
  dew: ['Dewpoint', 'Moisture near the ground. Around 60°F or more is usually needed for severe storms.'],
  stp: ['Tornado ingredients (STP)', 'Energy, shear, spin and low cloud bases together. 1+ is notable, 3+ is a strong signal.'],
};
const RISK_WORD = ['General thunderstorms', 'Marginal risk', 'Slight risk', 'Enhanced risk', 'Moderate risk', 'High risk'];

function warnCandidates(sim, view) {
  const out = [];
  for (const t of sim.tornadoes) if (t.active) {
    const ef = Math.max(0, efFromWind(t.wind * t.dmgFactor));
    // close enough that the colored damage path is clearly visible (about 40 px wide)
    const wYd = Math.max(t.width || 0, (t.maxWidth || 200) * 0.7), ppm = 40 * 1760 / wYd;
    const zoom = clamp(Math.log2(ppm * 24901.46 * Math.cos(t.lat * Math.PI / 180) / 256), 10.8, 13.4);
    // frame the tornado with its path behind it
    let [lon, lat] = [t.lon, t.lat]; const tr = t.track || [];
    if (tr.length > 3) { const viewMi = view.w / ppm, back = viewMi * 0.18; let d = 0, k = tr.length - 1; const mpl = miPerDegLon(t.lat);
      while (k > 0 && d < back) { d += Math.hypot((tr[k][0] - tr[k - 1][0]) * mpl, (tr[k][1] - tr[k - 1][1]) * 69.05); k--; }
      lon = (t.lon + tr[k][0]) / 2; lat = (t.lat + tr[k][1]) / 2; }
    out.push({ key: 'T' + t.id, score: 200 + t.wind, lon, lat, zoom, label: `Tornado on the ground${t.town ? ' · near ' + t.town : ''} · EF${ef} damage` });
  }
  for (const w of sim.activeWarnings()) {
    if (w.type !== 'TOR' && w.type !== 'SVR') continue; const s = sim.stormById.get(w.stormId); if (!s || !s.alive) continue;
    const [lon, lat] = mesoPos(sim, s); const tor = w.type === 'TOR';
    const rank = { radar: 150, observed: 170, pds: 185, emergency: 195 }[w.tag] || 150;
    out.push({ key: 'S' + s.id, score: tor ? rank + s.meso * 10 : 40 + s.intensity * 20 + (s.hail || 0) * 4, lon, lat, zoom: tor ? 9.4 : 8.8,
      label: tor ? `Tornado warning · ${w.counties || ''}` : `Severe thunderstorm warning · ${w.counties || ''}` });
  }
  return out;
}
// fit a box (lon/lat) without moving the map
function fitTarget(view, bb, maxZoom = 7.6) {
  const pad = 0.6, s = { cx: view.cx, cy: view.cy, zoom: view.zoom };
  view.fitBounds(bb[0] - pad, bb[1] - pad, bb[2] + pad, bb[3] + pad, 60);
  const [lon, lat] = view.center(), zoom = Math.min(view.zoom, maxZoom);
  view.cx = s.cx; view.cy = s.cy; view.zoom = s.zoom;
  return { lon, lat, zoom };
}
function briefingTarget(view, sim, now, label0) {
  const bb = (sim.outlook && outlookBBox(sim.outlook)) || [sim.scenario.region?.lon - 6 || -104, sim.scenario.region?.lat - 4 || 31, sim.scenario.region?.lon + 6 || -88, sim.scenario.region?.lat + 4 || 40];
  const slide = BRIEF[briefIdx % BRIEF.length];
  return { key: 'BRIEF-' + slide, ...fitTarget(view, bb, 6.9), brief: slide, dwell: slide === 'outlook' ? 13000 : 10000, label: label0 || 'Weather briefing · ' + BRIEF_TXT[slide][0] };
}
function tourTarget(view, sim, now) {
  const live = sim.storms.filter(s => s.alive && (s.type === 'stratiform' ? s.intensity > 0.25 : s.intensity > 0.35));
  if (!live.length) return null;
  // keep following the current storm while it lasts
  if (tour && now - tour.since < tour.dwell) { const s = sim.stormById.get(tour.id); if (s?.alive) return { ...tour, lon: s.lon, lat: s.lat }; }
  // every fourth stop: a quick look at the outlook
  tourCount++;
  if (tourCount % 4 === 0) { briefIdx = 0; tour = null; return { ...briefingTarget(view, sim, now), key: 'TOURBRIEF' + tourCount, dwell: 11000 }; }
  // otherwise a random storm or rain area, stronger ones more likely, not one shown just now
  const pool = live.filter(s => !recent.includes(s.id)); const list = pool.length ? pool : live;
  let tot = 0; const w = list.map(s => (tot += 0.4 + s.intensity));
  const r = Math.random() * tot, s = list[w.findIndex(v => v >= r)] || list[0];
  recent.push(s.id); if (recent.length > 4) recent.shift();
  const rain = s.type === 'stratiform', t0 = nearTown(s.lon, s.lat), town = t0 && t0 !== 'open country' ? t0 : '';
  tour = { key: 'TOUR' + s.id + ':' + tourCount, id: s.id, since: now, dwell: 17000, lon: s.lon, lat: s.lat, zoom: rain ? 8.0 : 9.2,
    label: `${rain ? 'Rain' : s.intensity > 0.6 ? 'Strong storm' : 'Storm'}${town ? ' near ' + town : ''}` };
  return tour;
}
// called every frame from the radar view; returns true when it moved the camera
export function camStep(view, now) {
  const sim = app.sim; const dt = Math.min(0.1, (now - (lastNow || now)) / 1000); lastNow = now;
  if (!streamer.on || !streamer.cam || !sim) { if (director.overlay) setBrief(null); return false; }
  if (now < camHoldUntil) { $('sm-cam').textContent = 'Auto camera paused · you moved the map'; return false; }
  const cs = warnCandidates(sim, view).sort((a, b) => b.score - a.score);
  const cur = cs.find(c => c.key === cam.key), best = cs[0], held = now - cam.since;
  let tgt = null;
  if (best) {
    tgt = cur || best;
    // switch after a while if something more important shows up, or at once for a big jump
    if (cur && best.key !== cur.key && ((held > 20000 && best.score > cur.score * 1.15) || best.score > cur.score + 60)) tgt = best;
    tour = null;
  } else {
    tgt = tourTarget(view, sim, now);
    if (!tgt) {   // nothing on radar: weather briefing
      if (!cam.key?.startsWith('BRIEF-') || held > (cam.dwell || 10000)) { if (cam.key?.startsWith('BRIEF-')) briefIdx++; tgt = briefingTarget(view, sim, now); }
      else tgt = cam.tgt;
    }
  }
  if (!tgt) return false;
  if (tgt.key !== cam.key) { cam.key = tgt.key; cam.since = now; cam.dwell = tgt.dwell; cam.tgt = tgt; setBrief(tgt.brief || null, sim); }
  // glide
  const k = 1 - Math.exp(-dt * 1.6);
  const tx = mercX(tgt.lon), ty = mercY(tgt.lat);
  view.cx += (tx - view.cx) * k; view.cy += (ty - view.cy) * k;
  const far = Math.hypot(tx - view.cx, ty - view.cy) * view.W / Math.max(1, view.w);
  const zt = far > 1.2 ? Math.min(tgt.zoom, view.zoom - 0.4) : tgt.zoom;
  view.zoom += (zt - view.zoom) * (1 - Math.exp(-dt * 0.9));
  view.invalidate();
  const el = $('sm-cam'); const txt = `<i></i>Auto camera · ${esc(tgt.label)}`; if (el._t !== txt) { el._t = txt; el.innerHTML = txt; }
  return true;
}

// ---------------- weather briefing: outlook / atmosphere map under the radar ----------------
let model = null, modelFor = null;
function getModel(sim) {
  const key = sim.scenario.seed + '|' + sim.scenario.name;
  if (modelFor !== key) {
    const bb = (sim.outlook && outlookBBox(sim.outlook)) || [-104, 30, -86, 42];
    model = makeModel(sim.outlook || { categorical: [] }, sim.scenario, 'stream:' + key, bb); model.startH = 12; model.err = [0, 0];   // the real (simulated) environment, not a forecast
    modelFor = key;
  }
  return model;
}
function setBrief(kind, sim) {
  director.overlay = kind ? { kind } : null;
  const card = $('sm-brief'); if (!card) return;
  if (!kind) { card.hidden = true; return; }
  const [title, txt] = BRIEF_TXT[kind];
  let legend = '';
  if (kind === 'outlook') legend = [0, 1, 2, 3, 4, 5].map(l => `<span><i style="background:${CAT_COLORS[l]}"></i>${['TSTM', 'MRGL', 'SLGT', 'ENH', 'MDT', 'HIGH'][l]}</span>`).join('');
  else { const rp = rampOf(kind); legend = `<div class="sm-ramp" style="background:linear-gradient(90deg,${rp.map(([, c]) => `rgb(${c[0]},${c[1]},${c[2]})`).join(',')})"></div><div class="sm-rl"><span>${rp[0][0]}</span><span>${rp.at(-1)[0]} ${PRODUCTS[kind].unit}</span></div>`; }
  const risk = kind === 'outlook' && sim?.outlook ? RISK_WORD[Math.max(0, ...sim.outlook.categorical.map(c => c.level))] : '';
  card.innerHTML = `<div class="sm-bt">${esc(title)}${risk ? ` · <b>${esc(risk)}</b>` : ''}</div><div class="sm-bx">${esc(txt)}</div><div class="sm-lg">${legend}</div><div class="sm-sim">Simulated · not a real forecast</div>`;
  card.hidden = false;
}
export function drawDirectorOverlay(view, ctx) {
  const o = director.overlay; if (!o || !streamer.on || !app.sim) return;
  const sim = app.sim;
  if (o.kind === 'outlook') {
    const ol = sim.outlook; if (!ol) return;
    const ring = (r, col) => { ctx.beginPath(); r.forEach(([lon, lat], i) => { const [x, y] = view.project(lon, lat); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.fillStyle = col; ctx.globalAlpha = 0.42; ctx.fill(); ctx.globalAlpha = 0.95; ctx.strokeStyle = col; ctx.lineWidth = 2.2; ctx.stroke(); };
    ctx.save(); (ol.tstm || []).forEach(c => ring(c.ring, CAT_COLORS[0])); ol.categorical.slice().sort((a, b) => a.level - b.level).forEach(c => ring(c.ring, CAT_COLORS[c.level])); ctx.restore();
  } else drawProduct(ctx, view, getModel(sim), o.kind, 17, 0.62);
}
// ---------------- alert pop-ups ----------------
const POP = {
  radar: { cls: 'tor', h: 'Tornado warning', s: 'Radar-indicated rotation' },
  observed: { cls: 'tor', h: 'Tornado confirmed', s: 'A tornado is on the ground' },
  pds: { cls: 'pds', h: 'PDS tornado warning', s: 'Particularly dangerous situation' },
  emergency: { cls: 'emg', h: 'Tornado emergency', s: 'Violent tornado heading for a town' },
  watch: { cls: 'watch', h: 'Tornado watch', s: 'Conditions are right for tornadoes' },
};
const queue = []; let showing = null, logIdx = -1, lastSim = null, lastT = 0;
function popFor(l) {
  const k = l.ref?.kind;
  if (l.kind === 'NEW' && ['radar', 'observed', 'pds', 'emergency'].includes(k)) return k;
  if (l.kind === 'UPGRADE' && k === 'observed') return 'observed';
  if (l.kind === 'PDS') return 'pds';
  if (l.kind === 'EMERGENCY') return 'emergency';
  if (/^WATCH/.test(l.kind) && /tornado/i.test(l.text) && !/expire|cancel/i.test(l.text)) return 'watch';
  return null;
}
export function alertStep() {
  const sim = app.sim; if (!sim) return;
  if (sim !== lastSim || logIdx < 0 || logIdx > sim.logs.length) { lastSim = sim; logIdx = sim.logs.length; lastT = sim.t; return; }
  const jumped = sim.t - lastT > 900 || sim.t < lastT; lastT = sim.t;
  const fresh = sim.logs.slice(logIdx); logIdx = sim.logs.length;
  if (!streamer.on || !streamer.alerts || jumped || !app.playing) return;
  for (const l of fresh) {
    const k = popFor(l); if (!k) continue;
    const sub = l.text.replace(/^.*?·\s*/, '').slice(0, 120);
    // an upgrade replaces a waiting pop-up for the same warning
    const same = queue.findIndex(q => q.warning && q.warning === l.ref?.warning); if (same >= 0) queue.splice(same, 1);
    queue.push({ k, sub, warning: l.ref?.warning });
    if (queue.length > 3) queue.splice(0, queue.length - 3);
  }
  if (!showing && queue.length) showNext();
}
function showNext() {
  const q = queue.shift(); if (!q) { showing = null; return; }
  const P = POP[q.k]; const el = document.createElement('div'); el.className = `sm-pop ${P.cls}`;
  el.innerHTML = `<div class="sm-h">${P.h}</div><div class="sm-s">${esc(P.s)}${q.sub ? ' · ' + esc(q.sub) : ''}</div><div class="sm-sim">Simulated · not a real alert</div>`;
  $('sm-alerts').appendChild(el); showing = el;
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); el.classList.add('out'); setTimeout(() => { el.remove(); showing = null; showNext(); }, 450); }, q.k === 'emergency' ? 9000 : 6500);
}
