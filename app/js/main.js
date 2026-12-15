// Bootstrap: load map data, wire the top bar, route views, run the frame loop.
import { app, loadPreset, loadScenario, resetSim } from './app/state.js';
import { loadGeo, loadSatellite } from './geo/geodata.js';
import { tileStatus } from './map/tiles.js';
import { initRadarView, frame as frameRadar, setMode, setFollow, frameScenario, toolKey, view as radarMap } from './views/radarView.js';
import { initHud, resetTicker, drawLegend } from './ui/hud.js';
import { initOps, openOps, render as renderOps, selectRef } from './ui/ops.js';
import { initArchiveViews, framePolygons, frameTracks } from './views/archiveViews.js';
import { initOutlookView, showOutlook, frameOutlook, outlookKey, renderSide } from './views/outlookView.js';
import { openScenarios, closeScenarios } from './ui/scenarios.js';
import { closeSurvey } from './views/survey.js';
import { getSaved, prefs, autosave } from './ui/storage.js';
import { snapshot } from './app/state.js';
import { initUpdater, isDesktop, appVersion, checkNow, onVersion } from './ui/updater.js';

const $ = id => document.getElementById(id);
const VIEWS = ['radar', 'history', 'polygons', 'tracks', 'outlook', 'forecast'];
let historyMode = 'polygons';

const bootT = performance.now();
let satReady;
// Loading screen: shows for LOAD_MS. The bar fills smoothly with time but never runs ahead of real progress.
const LOAD_MS = 5000;
let realPct = 0, loadTimer = null;
const LOAD_STEPS = [[0, 'Loading map data…'], [35, 'Loading imagery…'], [65, 'Starting the simulation…'], [90, 'Preparing radar…'], [100, 'Ready']];
function setLoad(p) {
  realPct = Math.max(realPct, p);
  if (loadTimer) return;
  loadTimer = setInterval(() => {
    const shown = Math.min(realPct, (performance.now() - bootT) / LOAD_MS * 100);
    $('load-fill').style.width = shown + '%'; $('load-pct').textContent = Math.round(shown) + '%';
    $('load-msg').textContent = LOAD_STEPS.filter(s => shown >= s[0]).at(-1)[1];
    if (shown >= 100) { clearInterval(loadTimer); loadTimer = 'done'; }
  }, 50);
}
async function boot() {
  satReady = loadSatellite();
  try {
    await loadGeo(n => setLoad(Math.min(70, n / 499688 * 70)));
  } catch (e) { clearInterval(loadTimer); $('load-msg').textContent = 'Could not load map data. Reload the page to try again.'; return; }
  setLoad(75);
  await Promise.race([satReady, new Promise(r => setTimeout(r, 4000))]);
  setLoad(90);
  satReady.then(sat => { if (sat && radarMap) radarMap.refreshBase(); });
  initRadarView(); initHud(); initOps(); initArchiveViews(); initOutlookView(); initUpdater(); onVersion(() => updateTitle());
  wireBar();
  app.bus.on('scenario', onScenario); app.bus.on('reset', onReset); app.bus.on('goto', v => go(v));
  app.bus.on('renamed', () => updateTitle());
  const p = prefs.get(); if (p.layers) Object.assign(app.layers, p.layers); if (p.basemap && p.basemapPicked) app.basemap = p.basemap;
  buildLayers();
  const auto = autosave.get(); const last = p.last && getSaved(p.last);
  let ok = false;
  if (auto) { try { loadScenario(auto, { resume: true }); ok = true; } catch (e) { console.warn('autosave unreadable', e); } }
  if (!ok) { if (last) loadScenario(last, { resume: true }); else loadPreset(0); }
  startAutosave();
  setLoad(100);
  await new Promise(r => setTimeout(r, Math.max(300, LOAD_MS + 300 - (performance.now() - bootT)))); // let the bar finish
  $('loading').classList.add('out'); setTimeout(() => { $('loading').hidden = true; }, 520);
  go(VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'radar');
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VIEWS.includes(h) && h !== app.view) go(h); });
  requestAnimationFrame(loop);
}

function onScenario() {
  const sim = app.sim; const zs = $('sel-zone'); if (zs) zs.value = app.zone;
  frameScenario(); resetTicker(); setFollow(true); setPlaying(false); updateTitle(); renderSide();
  if (sim.t > 0 && radarMap) { const f = sim.focus(); if (f?.storm) radarMap.setView(f.storm.lon, f.storm.lat, 8.4); }
}
function onReset() { resetTicker(); setPlaying(false); renderSide(); }
app.speed = 10;
function updateTitle() { if (!app.sim) return; const v = appVersion(); document.title = `AtmosX${v ? ' ' + v : ''} · ${app.sim.scenario.name}`; }

function go(v) {
  if (v === 'history') v = historyMode;
  if (v === 'polygons' || v === 'tracks') historyMode = v;
  app.view = v;
  const tab = v === 'polygons' || v === 'tracks' ? 'history' : v === 'forecast' ? 'outlook' : v;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === tab));
  const sec = v === 'forecast' ? 'outlook' : v;
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'view-' + sec));
  if (sec === 'outlook') showOutlook(v === 'forecast');
  if (location.hash.slice(1) !== v) history.replaceState(null, '', '#' + v);
  window.dispatchEvent(new Event('resize'));
}

function setPlaying(on) {
  if (on && app.sim.done) on = false;
  app.playing = on; const b = $('btn-play');
  b.querySelector('.ic').textContent = on ? '❚❚' : '▶'; b.querySelector('.lb').textContent = on ? 'Pause' : app.sim.done ? 'Ended' : 'Play';
  b.classList.toggle('playing', on); b.title = on ? 'Pause (Space)' : 'Play (Space)';
  $('startbig').hidden = on || app.sim.t > 0;
}

function wireBar() {
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => go(b.dataset.view));
  $('btn-play').onclick = () => setPlaying(!app.playing);
  $('hud-time').onclick = () => setPlaying(!app.playing);
  $('btn-reset').onclick = () => { resetSim(); };
  $('speeds').onclick = e => { const b = e.target.closest('button'); if (b) setSpeed(+b.dataset.s); };
  $('startbig').onclick = () => setPlaying(true);
  document.querySelectorAll('.hswitch button').forEach(b => b.onclick = () => go(b.dataset.h));
  $('ol-editbtn').onclick = () => go(app.view === 'forecast' ? 'outlook' : 'forecast');
  $('btn-skip').onclick = () => { app.sim.runTo(app.sim.t + 900); $('startbig').hidden = true; };
  $('btn-ops').onclick = () => openOps();
  $('btn-scen').onclick = () => openScenarios();
  $('btn-layers').onclick = e => {
    e.stopPropagation(); buildLayers(); const dd = $('layers-dd'); const open = !dd.classList.contains('open'); dd.classList.toggle('open', open);
    if (open) { const r = $('btn-layers').getBoundingClientRect(), m = $('layers-menu'); m.style.top = (r.bottom + 4) + 'px'; m.style.left = Math.max(8, Math.min(window.innerWidth - 240, r.right - 230)) + 'px'; }
  };
  window.addEventListener('resize', () => $('layers-dd').classList.remove('open'));
  $('bar').addEventListener('scroll', () => $('layers-dd').classList.remove('open'));
  document.addEventListener('click', e => { if (!e.target.closest('#layers-dd')) $('layers-dd').classList.remove('open'); });
  $('ticker').onclick = () => { try { const r = JSON.parse($('ticker').dataset.ref || 'null'); if (r) { go('radar'); selectRef(r); } } catch { } };
  window.addEventListener('keydown', e => {
    const tag = e.target.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (app.view === 'radar' && toolKey(e)) { e.preventDefault(); return; }
    if (app.view === 'forecast' && outlookKey(e)) { e.preventDefault(); return; }
    if (e.key === 'Escape') { closeScenarios(); closeSurvey(); return; }
    if (!$('modal').hidden) return;
    if (e.key === ' ') { e.preventDefault(); setPlaying(!app.playing); }
    else if (e.key === 'r' || e.key === 'R') resetSim();
    else if (e.key === 'o' || e.key === 'O') openOps();
    else if (e.key === 'f' || e.key === 'F') setFollow(!app.follow);
    else if (e.key === '1') setMode('VEL'); else if (e.key === '2') setMode('REF'); else if (e.key === '3') setMode('CC');
    else if (e.key === '+' || e.key === '=') stepSpeed(1); else if (e.key === '-') stepSpeed(-1);
  });
}
// Autosave: whenever something changes, and every few seconds while playing
let autoDirty = true;
function saveNow() { if (!app.sim || !autoDirty) return; autosave.set(snapshot()); autoDirty = false; }
function startAutosave() {
  for (const ev of ['outlook', 'outlook-quiet', 'scenario', 'reset', 'changed', 'renamed']) app.bus.on(ev, () => { autoDirty = true; setTimeout(saveNow, 300); });
  setInterval(() => { if (app.playing) autoDirty = true; saveNow(); }, 5000);
  window.addEventListener('pagehide', () => { autoDirty = true; saveNow(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { autoDirty = true; saveNow(); } });
}

const SPEEDS = [1, 5, 10, 20, 60];
function setSpeed(v) { app.speed = v; document.querySelectorAll('#speeds button').forEach(b => b.classList.toggle('on', +b.dataset.s === v)); }
function stepSpeed(d) { const i = Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(app.speed) + d)); setSpeed(SPEEDS[i]); }

const LAYERS = [['radar', 'Radar'], ['warnings', 'Tornado warnings'], ['svr', 'Severe thunderstorm warnings'], ['minor', 'Flash flood / special statements'], null,
  ['storms', 'Storm tracking'], ['tracks', 'Tornado paths'], ['lightning', 'Lightning'], null, ['counties', 'County borders'], ['roads', 'Highways'], ['cities', 'City labels']];
function buildLayers() {
  $('layers-menu').innerHTML = LAYERS.map(l => l ? `<label><input type="checkbox" data-l="${l[0]}" ${app.layers[l[0]] ? 'checked' : ''}> ${l[1]}</label>` : '<hr>').join('')
    + `<hr><div class="zrow">Map style <select id="sel-base">${[['imagery', 'Aerial imagery'], ['live', 'Live satellite + roads (internet)'], ['satellite', 'NASA satellite (low detail)'], ['dark', 'Dark']].map(([v, t]) => `<option value="${v}" ${app.basemap === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`
    + (isDesktop() ? `<hr><div class="zrow">AtmosX ${appVersion()} <button id="btn-upd" type="button">Check for updates</button></div>` : '')
    + (tileStatus.state === 'blocked' && app.basemap === 'live' ? '<div class="zrow note" style="white-space:normal;max-width:240px">Live imagery is blocked here, so the built-in aerial imagery is shown instead.</div>' : '')
    + `<div class="zrow">Time zone <select id="sel-zone">${['Eastern', 'Central', 'Mountain', 'Pacific'].map(z => `<option ${z === app.zone ? 'selected' : ''}>${z}</option>`).join('')}</select></div>`;
  $('layers-menu').onclick = e => { if (e.target.id === 'btn-upd') checkNow(); };
  $('layers-menu').onchange = e => {
    if (e.target.id === 'sel-zone') { app.zone = e.target.value; renderOps(true); return; }
    if (e.target.id === 'sel-base') { app.basemap = e.target.value; prefs.set({ basemap: app.basemap, basemapPicked: true }); return; }
    app.layers[e.target.dataset.l] = e.target.checked; prefs.set({ layers: app.layers }); radarMap.refreshBase();
  };
}

let last = performance.now(), lastOps = 0;
function loop(now) {
  const dt = Math.min(0.25, (now - last) / 1000); last = now;
  const sim = app.sim;
  if (sim && app.playing) { sim.advance(dt * app.speed); if (sim.done) setPlaying(false); }
  try {
    if (app.view === 'radar') frameRadar(now);
    else if (app.view === 'polygons') framePolygons(now);
    else if (app.view === 'tracks') frameTracks(now);
    else frameOutlook(now);
    if (now - lastOps > 400) { lastOps = now; renderOps(); }
  } catch (err) { console.error(err); }
  requestAnimationFrame(loop);
}

window.TornadicEarth = app; // handy for debugging in the console
boot();
