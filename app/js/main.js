// Bootstrap: load map data, wire the top bar, route views, run the frame loop.
import { app, loadPreset, loadScenario, resetSim } from './app/state.js';
import { loadGeo, loadSatellite } from './geo/geodata.js';
import { tileStatus } from './map/tiles.js';
import { initRadarView, frame as frameRadar, setMode, setFollow, frameScenario, toolKey, centerOn, select as selectThing, startTool, view as radarMap } from './views/radarView.js';
import { initHud, resetTicker, drawLegend } from './ui/hud.js';
import { initOps, openOps, render as renderOps, selectRef } from './ui/ops.js';
import { initMusic, setMusic, music } from './ui/music.js';
import { initSnow } from './ui/snow.js';
import { initStreamer, setStreamer, setStreamerOpt, streamer, alertStep } from './ui/streamer.js';
import { initArchiveViews, framePolygons, frameTracks } from './views/archiveViews.js';
import { initOutlookView, showOutlook, frameOutlook, outlookKey, renderSide } from './views/outlookView.js';
import { openScenarios, closeScenarios } from './ui/scenarios.js';
import { closeSurvey } from './views/survey.js';
import { getSaved, prefs, autosave } from './ui/storage.js';
import { snapshot } from './app/state.js';
import { initUpdater, isDesktop, appVersion, checkNow, onVersion } from './ui/updater.js';
import { initSound, soundCfg, saveSound, play } from './ui/sound.js';
import { initCareerView, enterCareer, leaveCareer, careerModeUi, inCareer, saveCareer, careerEndShift, careerCheckEnd, frameCareer, refreshCareer, careerTick } from './views/careerView.js';
import { getLeaderboard } from './career/online.js';
import { RANKS, rankOf } from './career/career.js';
import { initSeasonView, enterSeason, openHub, modeUi, inSeason, skipDay, autoNextDay, checkDayEnd, hideDayEnd, saveProgress, frameSeason } from './views/seasonView.js';

const $ = id => document.getElementById(id);
const VIEWS = ['radar', 'history', 'polygons', 'tracks', 'outlook', 'forecast', 'season', 'career'];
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
  // Christmas overhaul: everyone gets the Christmas look once (they can switch back in Settings → Interface)
  if (!prefs.get().xmas2026) prefs.set({ theme: 'christmas', xmas2026: true });
  applyTheme(prefs.get().theme); // before anything is shown
  initSnow($('loading'), $('menu'));
  initSound();
  satReady = loadSatellite();
  try {
    await loadGeo(n => setLoad(Math.min(70, n / 499688 * 70)));
  } catch (e) { clearInterval(loadTimer); $('load-msg').textContent = 'Could not load map data. Reload the page to try again.'; return; }
  setLoad(75);
  await Promise.race([satReady, new Promise(r => setTimeout(r, 4000))]);
  setLoad(90);
  satReady.then(sat => { if (sat && radarMap) radarMap.refreshBase(); });
  initRadarView(); initHud(); initOps(); initArchiveViews(); initOutlookView(); initUpdater(); onVersion(() => updateTitle());
  initMusic();
  initStreamer({ go, menuOpen: () => !$('menu').hidden || !$('modal').hidden, setFollow, closeOps: () => openOps(false), view: radarMap });
  initSeasonView({ go: v => go(v), setPlaying: on => setPlaying(on), flash: t => flashNote(t) });
  initCareerView({ go: v => go(v), setPlaying: on => setPlaying(on), flash: t => flashNote(t), centerOn: (lon, lat, z) => { app.follow = false; setFollow(false); centerOn(lon, lat, z); }, select: x => selectThing(x), startTool: t => { go('radar'); startTool(t); } });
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
  app.gameMode = 'sandbox';
  const h0 = location.hash.slice(1);
  go(VIEWS.includes(h0) && h0 !== 'season' && h0 !== 'career' ? h0 : 'radar');
  if (!/[?&]nomenu/.test(location.search)) showMenu();
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VIEWS.includes(h) && h !== app.view && (h !== 'season' || inSeason()) && (h !== 'career' || inCareer())) go(h); });
  requestAnimationFrame(loop);
}

function onScenario() {
  const sim = app.sim; const zs = $('sel-zone'); if (zs) zs.value = app.zone;
  frameScenario(); resetTicker(); setFollow(true); setPlaying(false); updateTitle(); renderSide();
  if (sim.t > 0 && radarMap) { const f = sim.focus(); if (f?.storm) radarMap.setView(f.storm.lon, f.storm.lat, 8.4); }
}
function onReset() { resetTicker(); setPlaying(false); renderSide(); }
app.speed = 10;
function updateTitle() {
  if (!app.sim) return; const v = appVersion();
  document.title = `TempestX${v ? ' ' + v : ''} · ${inSeason() ? (app.season?.name || 'Season') : app.sim.scenario.name}`;
  if ($('mm-ver')) $('mm-ver').textContent = `Version ${v || '—'} · fictional weather, not real alerts`;
}
// ---------- main menu ----------
function showMenu() { setPlaying(false); updateTitle(); $('menu').hidden = false; $('menu').classList.remove('out'); renderLeaderboard(); }
// main-menu leaderboard: the shared online one when available, otherwise the forecasters on this computer
async function renderLeaderboard() {
  const list = $('mm-lb-list'), src = $('mm-lb-src'); if (!list || $('mm-lb')?.hidden) return;
  const row = (i, e) => {
    const d = document.createElement('div'); d.className = 'lbrow';
    const n = document.createElement('span'); n.className = 'n'; n.textContent = i + 1;
    const a = document.createElement('span'); a.className = 'a'; a.textContent = String(e.avatar || '🌪️').slice(0, 4); a.style.background = /^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#3a7bff';
    const nm = document.createElement('b'); nm.textContent = String(e.name || 'Forecaster').slice(0, 32);
    const rk = document.createElement('small'); rk.textContent = `${RANKS[rankOf(+e.xp || 0)].name}${e.office ? ' · ' + String(e.office).slice(0, 4) : ''}`;
    const xp = document.createElement('em'); xp.textContent = `${(+e.xp || 0).toLocaleString()} XP${e.acc != null ? ' · ' + (+e.acc) + '%' : ''}`;
    d.append(n, a, nm, rk, xp); return d;
  };
  const show = (arr, label) => { list.textContent = ''; src.textContent = label; if (!arr.length) { const p = document.createElement('p'); p.className = 'dim'; p.textContent = 'No forecasters yet. Start a career to get on the board.'; list.appendChild(p); return; } arr.slice(0, 10).forEach((e, i) => list.appendChild(row(i, e))); };
  let local = [];
  try { const d = JSON.parse(localStorage.getItem('tempestx.career.v1')) || {}; local = Object.values(d.profiles || {}).map(p => ({ name: p.name, avatar: p.avatar, color: p.color, xp: p.xp, office: p.office, acc: p.stats?.accN ? Math.round(p.stats.accSum / p.stats.accN) : null })); } catch { }
  local.sort((a, b) => b.xp - a.xp); show(local, 'this computer');
  const lb = await getLeaderboard(10);
  if (lb && !$('menu').hidden) show(lb, 'all players · online');
}
function hideMenu() { $('menu').hidden = true; closeSettings(); }
function closeSettings() {
  $('layers-dd').classList.remove('open'); const m = $('layers-menu');
  if (m.classList.contains('float')) { m.classList.remove('float'); $('layers-dd').appendChild(m); }
}
function startSandbox() {
  hideMenu();
  if (inCareer()) leaveCareer();
  if (app.gameMode !== 'sandbox' || app.sim?.scenario?.career) {
    if (inSeason()) saveProgress();
    app.gameMode = 'sandbox'; app.seasonReview = null; hideDayEnd();
    const auto = autosave.get(); let ok = false;
    if (auto) { try { loadScenario(auto, { resume: true }); ok = true; } catch { } }
    if (!ok) loadPreset(0);
    modeUi(); careerModeUi();
  }
  updateTitle(); if (app.view === 'season' || app.view === 'career') go('radar'); else window.dispatchEvent(new Event('resize'));
}

function go(v) {
  if (v === 'outlook' && inCareer() && app.careerOutlookEdit && app.career?.shift) v = 'forecast';   // career: the outlook tab always opens your editable outlook
  if (v === 'history') v = historyMode;
  if (v === 'polygons' || v === 'tracks') historyMode = v;
  app.view = v;
  const tab = v === 'polygons' || v === 'tracks' ? 'history' : v === 'forecast' ? 'outlook' : v;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === tab));
  const sec = v === 'forecast' ? 'outlook' : v;
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'view-' + sec));
  modeUi(); careerModeUi();
  if (sec === 'career') refreshCareer();
  if (sec === 'outlook') showOutlook(v === 'forecast');
  if (location.hash.slice(1) !== v) history.replaceState(null, '', '#' + v);
  window.dispatchEvent(new Event('resize'));
}

function setPlaying(on) {
  if (on && app.sim.done) on = false;
  if (on && inCareer() && app.careerBlockPlay && app.careerBlockPlay()) on = false;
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
  $('btn-skipday').onclick = () => {
    if (inSeason()) { if (app.seasonReview != null) { flashNote('Reviewing a past day'); return; } skipDay({ fromRadar: true }); return; }
    if (inCareer()) { if (!app.sim.scenario.career) return; flashNote('Ending the shift…'); setTimeout(() => careerEndShift(), 30); return; }
    flashNote('Skipping to the end of the day…'); setTimeout(() => { app.sim.runTo(app.sim.endT); $('startbig').hidden = true; setPlaying(false); }, 30);
  };
  $('btn-menu').onclick = () => showMenu();
  $('mm-sandbox').onclick = () => startSandbox();
  // menu card pictures shuffle: a random order, a new one every few seconds, the two cards out of step
  document.querySelectorAll('.mm-pics').forEach((box, n) => {
    const imgs = [...box.querySelectorAll('img')]; if (imgs.length < 2) return;
    let order = [], cur = 0;
    const next = () => {
      if (!order.length) { order = imgs.map((_, i) => i).filter(i => i !== cur).sort(() => Math.random() - 0.5); }
      const i = order.shift(); imgs[cur].classList.remove('on'); imgs[i].classList.add('on'); cur = i;
    };
    setTimeout(() => setInterval(() => { if (!$('menu').hidden && !document.hidden) next(); }, 5200), 1800 + n * 2600);
  });
  $('mm-season').onclick = () => { hideMenu(); if (inCareer()) leaveCareer(); else saveNow(true); enterSeason(); updateTitle(); };
  $('mm-career').onclick = () => { hideMenu(); if (inSeason()) saveProgress(); else if (!inCareer()) saveNow(true); enterCareer(); updateTitle(); };
  $('mm-settings').onclick = e => {
    e.stopPropagation(); buildLayers(); const m = $('layers-menu');
    if (m.classList.contains('float')) { closeSettings(); return; }
    document.body.appendChild(m); m.classList.add('float');   // shown above the main menu
    const r = $('mm-settings').getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(window.innerWidth - 240, r.left + r.width / 2 - 115)) + 'px';
    m.style.top = Math.max(8, r.top - Math.min(m.offsetHeight || 420, window.innerHeight - 16) - 6) + 'px';
  };
  $('btn-ops').onclick = () => openOps();
  $('btn-scen').onclick = () => openScenarios();
  $('btn-layers').onclick = e => {
    e.stopPropagation(); buildLayers(); const dd = $('layers-dd'); const open = !dd.classList.contains('open'); dd.classList.toggle('open', open);
    if (open) { const r = $('btn-layers').getBoundingClientRect(), m = $('layers-menu'); m.style.top = (r.bottom + 4) + 'px'; m.style.left = Math.max(8, Math.min(window.innerWidth - 240, r.right - 230)) + 'px'; }
  };
  window.addEventListener('resize', () => closeSettings());
  $('bar').addEventListener('scroll', () => closeSettings());
  document.addEventListener('click', e => { if (!e.target.closest('#layers-dd, #layers-menu')) closeSettings(); });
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
    else if (e.key === 'm' || e.key === 'M') { soundCfg.on = !soundCfg.on; saveSound(); flashNote(soundCfg.on ? 'Sound on' : 'Sound muted'); if (soundCfg.on) play('sps'); }
    else if (e.key === '1') setMode('VEL'); else if (e.key === '2') setMode('REF'); else if (e.key === '3') setMode('CC');
    else if (e.key === '+' || e.key === '=') stepSpeed(1); else if (e.key === '-') stepSpeed(-1);
  });
}
// Autosave: whenever something changes, and every few seconds while playing
let autoDirty = true;
function saveNow(force) {
  if (!app.sim) return;
  if (inSeason()) { saveProgress(); return; } // season days are saved in the season, never over the sandbox
  if (inCareer()) { saveCareer(); return; }    // career shifts are saved in the career
  if (!autoDirty && !force) return; autosave.set(snapshot()); autoDirty = false;
}
function startAutosave() {
  for (const ev of ['outlook', 'outlook-quiet', 'scenario', 'reset', 'changed', 'renamed']) app.bus.on(ev, () => { autoDirty = true; setTimeout(saveNow, 300); });
  setInterval(() => { if (app.playing) autoDirty = true; saveNow(); }, 5000);
  window.addEventListener('pagehide', () => { autoDirty = true; saveNow(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { autoDirty = true; saveNow(); } });
}

const SPEEDS = [1, 5, 10, 20, 60, 120, 240];
function setSpeed(v) { app.speed = v; document.querySelectorAll('#speeds button').forEach(b => b.classList.toggle('on', +b.dataset.s === v)); }
function stepSpeed(d) { const i = Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(app.speed) + d)); setSpeed(SPEEDS[i]); }

const LAYERS = [['radar', 'Radar'], ['warnings', 'Tornado warnings'], ['svr', 'Severe thunderstorm warnings'], ['minor', 'Flash flood / special statements'], ['watches', 'Watches (tornado, severe, flood)'], ['mds', 'Mesoscale discussions'], null,
  ['storms', 'Storm tracking'], ['tracks', 'Tornado paths'], ['buildings', 'Damaged buildings and roads (live map)'], ['lightning', 'Lightning'], null, ['counties', 'County borders'], ['roads', 'Highways'], ['cities', 'City labels']];
// Interface themes (Settings → Interface). 'broadcast' is the default look.
export const THEMES = [
  ['christmas', 'Christmas', 'Red, green and gold, with lights and snow', 'linear-gradient(135deg,#d4192b 0 45%,#1c8f45 45% 75%,#ffd34d 75%)'],
  ['broadcast', 'TV broadcast', 'Bold banners', 'linear-gradient(135deg,#2560d8 0 50%,#e11b2e 50% 70%,#ffc72c 70%)'],
  ['classic', 'Classic', 'Original TempestX', 'linear-gradient(135deg,#24282e 0 60%,#ff4fc8 60%)'],
  ['glass', 'Storm-ops glass', 'See-through, cyan', 'linear-gradient(135deg,#0b1a24 0 55%,#35e0ff 55%)'],
  ['terminal', 'Retro terminal', 'Green on black', 'linear-gradient(135deg,#000 0 55%,#7dff8a 55% 78%,#ffb000 78%)'],
  ['light', 'Light', 'White and blue', 'linear-gradient(135deg,#fff 0 60%,#1f6feb 60%)'],
];
export function applyTheme(t) {
  if (!THEMES.some(x => x[0] === t)) t = 'broadcast';
  app.theme = t;
  if (t === 'broadcast') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
}
function buildLayers() {
  $('layers-menu').innerHTML = `<h4>Streamer mode</h4><div class="zrow"><button type="button" id="btn-stream" class="pri">${streamer.on ? 'Leave streamer mode' : '▶ Start streamer mode'}</button><small class="note">(B)</small></div>
      <label><input type="checkbox" data-sm="cam" ${streamer.cam ? 'checked' : ''}> Auto camera (follows the biggest threat)</label>
      <label><input type="checkbox" data-sm="alerts" ${streamer.alerts ? 'checked' : ''}> Big alert pop-ups for tornado warnings</label><hr><h4>Interface</h4><div class="themes">${THEMES.map(([id, name, sub, sw]) => `<button type="button" data-theme-pick="${id}" class="${app.theme === id ? 'on' : ''}"><i style="background:${sw}"></i>${name}<small>${sub}</small></button>`).join('')}</div><hr><h4>Map layers</h4>` + LAYERS.map(l => l ? `<label><input type="checkbox" data-l="${l[0]}" ${app.layers[l[0]] ? 'checked' : ''}> ${l[1]}</label>` : '<hr>').join('')
    + `<hr><h4>Sound</h4>
      <label><input type="checkbox" data-music="1" ${music.on ? 'checked' : ''}> Main menu music <small class="note">(fades out when you start)</small></label>
      <label><input type="checkbox" data-snd="on" ${soundCfg.on ? 'checked' : ''}> Sound effects <small class="note">(M to mute)</small></label>
      <div class="zrow">Volume <input type="range" id="snd-vol" min="0" max="1" step="0.05" value="${soundCfg.vol}" style="flex:1;accent-color:var(--hi)"> <button type="button" id="snd-test">Test</button></div>
      <label><input type="checkbox" data-snd="warnings" ${soundCfg.warnings !== false ? 'checked' : ''}> Warnings</label>
      <label><input type="checkbox" data-snd="watches" ${soundCfg.watches !== false ? 'checked' : ''}> Watches and discussions</label>`
    + `<hr><h4>Map</h4><div class="zrow">Map style <select id="sel-base">${[['imagery', 'Aerial imagery'], ['live', 'Live satellite + roads (internet)'], ['satellite', 'NASA satellite (low detail)'], ['dark', 'Dark']].map(([v, t]) => `<option value="${v}" ${app.basemap === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>`
    + (isDesktop() ? `<hr><div class="zrow">TempestX ${appVersion()} <button id="btn-upd" type="button">Check for updates</button></div>` : '')
    + (tileStatus.state === 'blocked' && app.basemap === 'live' ? '<div class="zrow note" style="white-space:normal;max-width:240px">Live imagery is blocked here, so the built-in aerial imagery is shown instead.</div>' : '')
    + `<div class="zrow">Time zone <select id="sel-zone">${['Eastern', 'Central', 'Mountain', 'Pacific'].map(z => `<option ${z === app.zone ? 'selected' : ''}>${z}</option>`).join('')}</select></div>`;
  $('layers-menu').onclick = e => {
    if (e.target.id === 'btn-upd') checkNow();
    if (e.target.id === 'btn-stream') { closeSettings(); setStreamer(!streamer.on); return; }
    const tp = e.target.closest('[data-theme-pick]');
    if (e.target.id === 'snd-test') { e.stopPropagation(); soundCfg.on = true; saveSound(); play('tornado'); buildLayers(); return; }
    if (tp) { e.stopPropagation(); applyTheme(tp.dataset.themePick); prefs.set({ theme: app.theme }); buildLayers(); } // menu stays open to compare looks
  };
  $('layers-menu').oninput = e => { if (e.target.id === 'snd-vol') { soundCfg.vol = +e.target.value; saveSound(); } };
  $('layers-menu').onchange = e => {
    if (e.target.dataset.music) { setMusic(e.target.checked); return; }
    if (e.target.dataset.sm) { setStreamerOpt(e.target.dataset.sm, e.target.checked); return; }
    if (e.target.dataset.snd) { soundCfg[e.target.dataset.snd] = e.target.checked; saveSound(); if (e.target.dataset.snd === 'on' && e.target.checked) play('sps'); return; }
    if (e.target.id === 'snd-vol') { saveSound(); play('sps'); return; }
    if (e.target.id === 'sel-zone') { app.zone = e.target.value; renderOps(true); return; }
    if (e.target.id === 'sel-base') { app.basemap = e.target.value; prefs.set({ basemap: app.basemap, basemapPicked: true }); return; }
    app.layers[e.target.dataset.l] = e.target.checked; prefs.set({ layers: app.layers }); radarMap.refreshBase();
  };
}

let last = performance.now(), lastOps = 0;
function loop(now) {
  const dt = Math.min(0.25, (now - last) / 1000); last = now;
  const sim = app.sim;
  if (sim && app.playing) { sim.advance(dt * app.speed); if (sim.done) { setPlaying(false); if (inSeason()) autoNextDay(); } }
  if (sim?.done) { checkDayEnd(); careerCheckEnd(); }
  careerTick();
  try {
    alertStep();
    if (app.view === 'radar') frameRadar(now);
    else if (app.view === 'polygons') framePolygons(now);
    else if (app.view === 'tracks') frameTracks(now);
    else if (app.view === 'season') frameSeason(now);
    else if (app.view === 'career') frameCareer(now);
    else frameOutlook(now);
    if (now - lastOps > 400) { lastOps = now; renderOps(); }
  } catch (err) { console.error(err); }
  requestAnimationFrame(loop);
}

window.TornadicEarth = app; // handy for debugging in the console
boot();

// small message that fades out (e.g. "Sound muted")
function flashNote(text) {
  let n = document.getElementById('flash-note');
  if (!n) { n = document.createElement('div'); n.id = 'flash-note'; document.body.appendChild(n); }
  n.textContent = text; n.classList.remove('out'); clearTimeout(n._t); n._t = setTimeout(() => n.classList.add('out'), 1300);
}
