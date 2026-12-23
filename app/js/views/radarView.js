// Main radar operations view: map + radar + overlays + interaction tools.
import { app } from '../app/state.js';
import { MapView, STYLES } from '../map/MapView.js';
import { tileStatus, TILE_CREDIT } from '../map/tiles.js';
import { requestStructures, drawStructures, OSM_CREDIT } from '../map/structures.js';
import { loadImageryIndex, imageryReady, imageryCredit } from '../map/imagery.js';
import { RadarRenderer } from '../radar/RadarRenderer.js';
import { drawWatches, drawMds, drawWarnings, drawTornadoTracks, drawTornadoMarkers, drawStorms, drawLightning, drawChasers, drawDraft } from '../map/overlays.js';
import { nearestRadar, nearTown, GEO } from '../geo/geodata.js';
import { outlookBBox } from '../sim/outlook.js';
import { mesoPos } from '../sim/storms.js';
import { pointInPoly, distMi, esc } from '../util/core.js';
import { WTYPES, wkey } from '../sim/warnings.js';
import { updateHud, drawLegend } from '../ui/hud.js';
import { camStep, drawDirectorOverlay } from '../ui/streamer.js';

const $ = id => document.getElementById(id);
export let view, radar;
let lastRadar = 0, radarKey = '', lastHud = 0;
app.tool = null;

export function initRadarView() {
  view = new MapView($('radar-canvas'), { style: 'satellite' });
  radar = new RadarRenderer();
  window.TornadicEarthMap = view;
  let pend = 0; loadImageryIndex(() => { if (!pend) pend = setTimeout(() => { pend = 0; view.refreshBase(); }, 200); }).then(ix => { if (ix) view.refreshBase(); });
  view.bus.on('userpan', () => { if (app.follow) setFollow(false); });
  view.bus.on('click', (p, ll) => onClick(p, ll));
  view.bus.on('dblclick', () => { if (app.tool?.kind === 'warning') finishDraw(); });
  view.bus.on('hover', (p, ll) => hoverReadout(ll));
  $('btn-follow').onclick = () => setFollow(!app.follow);
  document.querySelectorAll('#modes button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  return view;
}

export function setMode(m) {
  app.mode = m; document.querySelectorAll('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  radarKey = ''; drawLegend();
}
export function setFollow(on) {
  app.follow = on; if (on) app.followZoomed = false; const b = $('btn-follow'); b.classList.toggle('on', on); b.textContent = on ? 'Following target' : 'Follow target';
}
export function frameScenario() {
  const { lon, lat } = app.sim.scenario.region;
  view.setView(lon, lat, 6.4);
}
export function centerOn(lon, lat, zoom) { view.setView(lon, lat, zoom ?? Math.max(view.zoom, 8.4)); }

function focusTarget() {
  const f = app.sim.focus(); if (!f) return null;
  if (f.tornado) return [f.tornado.lon, f.tornado.lat];
  if (f.storm) return mesoPos(app.sim, f.storm);
  return null;
}

const SCAN_SEC = 120;
// One big radar for the whole map: it sits in the middle of the day's risk area (fixed for the day) and its
// range covers everything, so every bin fans out from one point and there are no seams between radars.
let big = null;
function bigRadar(sim) {
  const sc = sim.scenario, key = `${sc.seed}|${sc.name}|${sc.date || ''}`;
  if (big?.key === key) return big;
  const bb = sim.outlook && outlookBBox(sim.outlook);
  const lon = bb ? (bb[0] + bb[2]) / 2 : sc.region?.lon ?? -97.5, lat = bb ? (bb[1] + bb[3]) / 2 : sc.region?.lat ?? 37.5;
  const town = nearTown(lon, lat);
  big = { key, id: 'KTPX', name: `TempestX Doppler${town && town !== 'open country' ? ' · near ' + town : ''}`, lon, lat, naz: 1440, maxr: 1200, big: true };
  return big;
}
let scan = null;
// a frozen copy of what the radar needs, taken at the start of each scan
function takeScan(sim, no) {
  const storms = sim.storms.filter(s => s.intensity >= 0.03 || s.meso >= 0.25).map(s => ({ ...s, history: null, shape: { ...s.shape } }));
  const tornadoes = sim.tornadoes.filter(t => t.active).map(t => ({ ...t, track: null }));
  return { sim, no, version: sim.version, t: sim.t, scenario: sim.scenario, storms, tornadoes, tornadoById: new Map(tornadoes.map(t => [t.id, t])) };
}
export function frame(now) {
  const sim = app.sim; if (!sim) return;
  if (camStep(view, now)) { /* streamer auto camera is driving */ }
  else if (app.follow) {
    const t = focusTarget();
    if (t) {
      view.panTo(t[0], t[1], 0.08);
      if (!app.followZoomed && view.zoom < 8.5) view.zoomAt(view.w / 2, view.h / 2, Math.min(0.12, 8.6 - view.zoom));
      else app.followZoomed = true;
    }
  }
  // radar site: nearest to target when following, else view centre
  const [clon, clat] = view.center();
  const site = bigRadar(sim);
  if (site !== app.site) { app.site = site; drawLegend(); radarKey = ''; }   // a new day or scenario moves the big radar
  // Radar volume scans: a new picture every 2 simulated minutes, like a real radar. Between scans the
  // radar shows the storms as they were at the last scan (moving the map uses that same scan).
  const scanNo = Math.floor(sim.t / SCAN_SEC);
  if (!scan || scan.sim !== sim || scan.no !== scanNo || (!app.playing && scan.version !== sim.version && scan.t === sim.t)) scan = takeScan(sim, scanNo);
  if (app.layers.radar) radar.update(view, scan, app.mode, site, GEO.radars);
  app.scanUtc = sim.utc(radar.shownT ?? scan.t);   // the time of the scan on screen
  const want = app.basemap === 'dark' ? STYLES.radar : app.basemap === 'live' && tileStatus.state !== 'blocked' ? STYLES.live
    : (app.basemap === 'imagery' || app.basemap === 'live') && imageryReady() ? STYLES.imagery : STYLES.satellite;
  if (view.style !== want) { view.style = want; view.refreshBase(); }
  view.maxZoom = view.style.live ? 17.5 : view.style.imagery ? 14.5 : 13; if (view.zoom > view.maxZoom) view.setView(...view.center(), view.maxZoom);
  if (view.showCounties !== app.layers.counties || view.showRoads !== app.layers.roads) { view.showCounties = app.layers.counties; view.showRoads = app.layers.roads; view.refreshBase(); }
  view.showCities = app.layers.cities;
  view.drawBase();
  const ctx = view.ctx;
  drawDirectorOverlay(view, ctx);   // streamer mode weather briefing: outlook / atmosphere map
  if (app.layers.radar) radar.draw(view, ctx, (app.mode === 'REF' ? 0.9 : 0.95) * (view.zoom > 10.5 ? Math.max(0.05, 1 - (view.zoom - 10.5) * 0.4) : 1));
  view.drawStateLabels(ctx);
  const sel = app.selected;
  if (app.layers.watches && sim.watches) drawWatches(view, ctx, sim.watches.filter(w => w.status === 'active'), { labels: view.zoom < 9.5 });
  if (app.radarExtra) app.radarExtra(view, ctx);
  if (app.layers.mds && sim.mds) drawMds(view, ctx, sim.mds.filter(m => m.status === 'active'), { labels: true });
  if (app.layers.warnings) {
    const ws = sim.activeWarnings().filter(w => (w.type === 'TOR') || ((w.type === 'SVR' || w.type === 'SMW') && app.layers.svr) || ((w.type === 'FFW' || w.type === 'SPS') && app.layers.minor));
    drawWarnings(view, ctx, ws, { selected: sel?.kind === 'warning' ? sel.id : null, fill: true });
  }
  if (app.layers.tracks) drawTornadoTracks(view, ctx, sim.tornadoes, { swath: view.zoom > 10.3, markers: true });
  // real buildings and roads near tornado paths (needs the live map and the internet)
  if (app.layers.buildings !== false && app.layers.tracks && view.style.live && tileStatus.state === 'live') { requestStructures(view, sim.tornadoes); app.osmShown = drawStructures(view, ctx, sim); } else app.osmShown = false;
  if (app.layers.lightning) drawLightning(view, ctx, sim, { speed: app.playing ? app.speed : 1 });
  if (app.layers.storms) drawStorms(view, ctx, sim, { tracks: view.zoom > 6, labels: true, selected: sel?.kind === 'storm' ? sel.id : null });
  drawTornadoMarkers(view, ctx, sim, sim.focus()?.tornado?.id);
  view.drawLabels(ctx);
  if (app.tool?.kind === 'warning') drawDraft(view, ctx, app.tool.pts, WTYPES[app.tool.cfg.key]?.color || '#fff');
  if (now - lastHud > 180) { updateHud(view); lastHud = now; }
}

// ---- interaction ----
function onClick(p, [lon, lat]) {
  const sim = app.sim; const tool = app.tool;
  if (tool?.kind === 'warning') { tool.pts.push([+lon.toFixed(4), +lat.toFixed(4)]); updateHint(); return; }
  if (tool?.kind === 'spawn') { sim.addEvent({ kind: 'storm', lon, lat, type: tool.type || 'supercell', ...(tool.sev === false ? { sev: false } : {}) }); endTool(); app.bus.emit('changed'); return; }
  if (tool?.kind === 'pick') { const cb = tool.cb; endTool(); cb(lon, lat); return; }
  // select nearest storm / tornado within 22 px, else smallest warning polygon containing the point
  let best = null, bd = 22;
  for (const t of sim.activeTornadoes()) { const [x, y] = view.project(t.lon, t.lat); const d = Math.hypot(x - p[0], y - p[1]); if (d < bd) { bd = d; best = { kind: 'tornado', id: t.id }; } }
  for (const s of sim.storms) { if (s.intensity < 0.3) continue; const [x, y] = view.project(s.lon, s.lat); const d = Math.hypot(x - p[0], y - p[1]); if (d < bd) { bd = d; best = { kind: 'storm', id: s.id }; } }
  if (!best) {
    const hits = sim.activeWarnings().filter(w => pointInPoly(lon, lat, w.poly)).sort((a, b) => WTYPES[wkey(b)].rank - WTYPES[wkey(a)].rank);
    if (hits.length) best = { kind: 'warning', id: hits[0].id };
  }
  select(best);
}
export function select(sel) {
  app.selected = sel; app.bus.emit('select', sel);
}

export function startTool(tool) {
  app.tool = tool; view.drawMode = tool.kind === 'warning'; document.body.classList.add('drawing'); updateHint();
}
export function endTool() { app.tool = null; view.drawMode = false; document.body.classList.remove('drawing'); $('draw-hint').hidden = true; }
function updateHint() {
  const h = $('draw-hint'); const t = app.tool; if (!t) { h.hidden = true; return; }
  h.hidden = false;
  h.innerHTML = t.kind === 'warning' ? `Drawing ${esc(WTYPES[t.cfg.key].name)}: click to add corners (${t.pts.length}). Double-click or Enter to issue · Backspace removes a corner · Esc cancels`
    : t.kind === 'spawn' ? 'Click the map where the new storm should form · Esc cancels'
    : esc(t.label || 'Click the map to choose a location · Esc cancels');
}
export function finishDraw() {
  const t = app.tool; if (!t || t.kind !== 'warning') return;
  if (t.pts.length < 3) { $('draw-hint').textContent = 'A warning polygon needs at least 3 corners.'; return; }
  const c = t.cfg;
  if (app.careerWarnCheck && !app.careerWarnCheck(t.pts)) return;
  const ev = app.sim.addEvent({ kind: 'warning', type: c.type, tag: c.tag, poly: t.pts.slice(), durMin: c.durMin, desc: c.desc, office: c.office || null, stormId: c.stormId || null, ownerOffice: app.careerOffice && app.gameMode === 'career' ? app.careerOffice : null });
  if (app.onPlayerWarning && app.gameMode === 'career') app.onPlayerWarning(ev);
  endTool(); app.bus.emit('changed');
}
export function toolKey(e) {
  const t = app.tool; if (!t) return false;
  if (e.key === 'Escape') { endTool(); return true; }
  if (t.kind === 'warning') {
    if (e.key === 'Enter') { finishDraw(); return true; }
    if (e.key === 'Backspace') { t.pts.pop(); updateHint(); return true; }
  }
  return false;
}

function hoverReadout([lon, lat]) {
  const r = radar.sample(view, lon, lat); const el = $('readout');
  let s = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°W`;
  if (r) {
    if (app.mode === 'REF' && r.dbz > 5) s += ` · ${Math.round(r.dbz)} dBZ`;
    if (app.mode === 'VEL' && (r.dbz > 5 || r.cc === -1)) s += ` · ${Math.round(Math.abs(r.vel))} kt ${r.vel < 0 ? 'inbound' : 'outbound'}`;
    if (app.mode === 'CC' && r.cc > 0) s += ` · CC ${r.cc.toFixed(2)}`;
  }
  el.textContent = s + '  ·  ' + (view.style.live ? TILE_CREDIT + (app.osmShown ? ' · ' + OSM_CREDIT : '') : view.style.imagery ? imageryCredit() + ' · NASA Blue Marble' : 'Imagery: NASA Blue Marble') + ' · all weather simulated';
}
