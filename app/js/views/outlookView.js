// Severe Weather Outlook display + simple outlook editor
// (pick a color, then Draw freehand, Place a ready-made area, or Erase).
import { app, setOutlook, regenOutlook } from '../app/state.js';
import { MapView } from '../map/MapView.js';
import { PROB_LEVELS, PROB_COLORS, CAT_COLORS, CAT_SHORT, outlookRisk, chasersInRisk, stampAreas, discussionText } from '../sim/outlook.js';
import { outlookBBox as _obb } from '../sim/outlook.js';
import { RISK_NAMES, RISK_TEXT, SETUPS, EXPERIENCE } from '../sim/scenario.js';
import { GEO } from '../geo/geodata.js';
import { chaikin, esc, fmtDate, localToUtc, pointInPoly, polyBBox } from '../util/core.js';

const $ = id => document.getElementById(id);
let ov, olFitted = false, layer = 'categorical', editing = false, draft = null, hatch = null, msg = '';
let original = null, showCat = true, tool = 'draw', level = 2, sig = false, size = 1, stroke = null, undo = [], hover = null;
const clone = o => JSON.parse(JSON.stringify(o));
const TOOLS = [['draw', '✏️ Draw', 'Press and drag on the map to outline an area. Let go to finish.'], ['place', '◎ Place', 'Click the map to drop a ready-made risk area there.'], ['erase', '⌫ Erase', 'Click an area to remove it.'], ['move', '✋ Move map', 'Drag to pan, scroll to zoom.']];

// Career mode edits the player's own outlook instead of the day's: { get, set, side(el, o, editing), header(o), under(ctx, ov) }
let src = null;
export function setOutlookSource(s) { src = s; draft = null; original = null; undo = []; olFitted = false; }
const baseOl = () => src ? src.get() : app.sim.outlook;
export function initOutlookView() {
  ov = new MapView($('ol-canvas'), { style: 'outlook', minZoom: 3 });
  document.querySelectorAll('#ol-tabs button').forEach(b => b.onclick = () => { setLayer(b.dataset.layer); });
  ov.bus.on('pdown', (p, ll) => { if (editing && tool === 'draw') stroke = [ll]; });
  ov.bus.on('pmove', (p, ll) => {
    if (!stroke) return; const last = ov.project(...stroke.at(-1));
    if (Math.hypot(last[0] - p[0], last[1] - p[1]) > 5) stroke.push(ll);
  });
  ov.bus.on('pup', () => { if (stroke) { finishStroke(); stroke = null; } });
  ov.bus.on('click', (p, ll) => { if (!editing) return; if (tool === 'place') place(ll); else if (tool === 'erase') erase(ll); });
  ov.bus.on('hover', (p, ll) => { hover = editing && tool === 'place' ? ll : null; });
  app.bus.on('scenario', () => { draft = null; original = null; undo = []; olFitted = false; renderSide(); legend(); });
  app.bus.on('outlook', () => renderSide());
}
export function showOutlook(edit) {
  editing = edit; stroke = null;
  if (edit) { draft = clone(baseOl()); original = clone(baseOl()); undo = []; msg = ''; }
  $('ol-h').textContent = edit ? 'Editing outlook' : 'Severe Weather Outlook';
  $('ol-editbtn').textContent = edit ? 'Done editing' : 'Edit outlook';
  $('ol-tools').hidden = !edit;
  setTool(edit ? tool : 'move'); tabs(); legend(); renderSide(); if (edit) tools(); ov.resize(); fitOl();
}
const cur = () => editing ? (draft ||= clone(baseOl())) : baseOl();
function tabs() { document.querySelectorAll('#ol-tabs button').forEach(b => b.classList.toggle('on', b.dataset.layer === layer)); }
function setLayer(l) {
  layer = l; sig = false;
  const lv = levelsFor(l).map(x => x[0]); if (!lv.includes(level)) level = lv[Math.min(1, lv.length - 1)];
  tabs(); legend(); if (editing) tools();
}
function setTool(t) { tool = t; ov.panLock = editing && t === 'draw'; ov.canvas.style.cursor = !editing || t === 'move' ? '' : 'crosshair'; }

function hatchPattern(ctx) {
  if (!hatch) {
    hatch = document.createElement('canvas'); hatch.width = hatch.height = 10; const h = hatch.getContext('2d');
    h.strokeStyle = 'rgba(20,20,20,.85)'; h.lineWidth = 1.2; h.beginPath(); h.moveTo(0, 10); h.lineTo(10, 0); h.moveTo(-2, 2); h.lineTo(2, -2); h.moveTo(8, 12); h.lineTo(12, 8); h.stroke();
  }
  return ctx.createPattern(hatch, 'repeat');
}
function levelsFor(l) {
  if (l === 'categorical') return [0, 1, 2, 3, 4, 5].map(v => [v, CAT_SHORT[v], v ? RISK_NAMES[v] : 'General thunderstorms', CAT_COLORS[v]]);
  return PROB_LEVELS[l].map(p => [p, `${p}%`, '', PROB_COLORS[l][p]]);
}
const colorNow = () => sig ? '#222' : levelsFor(layer).find(x => x[0] === level)?.[3] || '#fff';

function fitOl() { if (olFitted) return; if (ov.w < 50) ov.resize(); if (ov.w < 50) return; const b = src?.bbox ? src.bbox() : [-124.5, 24.5, -67, 49.5]; ov.fitBounds(b[0], b[1], b[2], b[3], 10); olFitted = true; }
export function frameOutlook() {
  if (!ov) return; fitOl(); const o = cur(); const ctx = ov.ctx;
  ov.drawBase();
  if (src?.under) src.under(ctx, ov, layer);
  ctx.save(); ctx.lineJoin = 'round';
  const fa = src?.fillAlpha ? src.fillAlpha() : 0.95;
  const fillRing = (ring, color) => { ov.pathLonLat(ctx, ring, true); ctx.fillStyle = color; ctx.globalAlpha = fa; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(30,30,30,.75)'; ctx.lineWidth = 1.6; ctx.stroke(); };
  if (layer === 'categorical') { (o.tstm || []).forEach(c => fillRing(c.ring, CAT_COLORS[0])); o.categorical.slice().sort((a, b) => a.level - b.level).forEach(c => fillRing(c.ring, CAT_COLORS[c.level])); }
  else {
    const guide = editing && showCat;
    if (guide) {
      // faint categorical areas underneath as a guide for placing probabilities
      [...(o.tstm || []).map(c => ({ level: 0, ring: c.ring })), ...o.categorical.slice().sort((a, b) => a.level - b.level)].forEach(c => {
        ov.pathLonLat(ctx, c.ring, true); ctx.fillStyle = CAT_COLORS[c.level]; ctx.globalAlpha = 0.22; ctx.fill();
        ctx.globalAlpha = 0.8; ctx.strokeStyle = CAT_COLORS[c.level]; ctx.lineWidth = 1.6; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
      });
    }
    const probAlpha = guide ? 0.7 : 0.95;
    (o[layer] || []).slice().sort((a, b) => a.p - b.p).forEach(c => { ov.pathLonLat(ctx, c.ring, true); ctx.fillStyle = PROB_COLORS[layer][c.p] || '#888'; ctx.globalAlpha = probAlpha; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(30,30,30,.75)'; ctx.lineWidth = 1.6; ctx.stroke(); });
    for (const s of o.sig?.[layer] || []) { ov.pathLonLat(ctx, s.ring, true); ctx.fillStyle = hatchPattern(ctx); ctx.fill(); ctx.strokeStyle = '#111'; ctx.lineWidth = s.level > 1 ? 3.5 : 2.5; ctx.stroke(); }
  }
  ctx.strokeStyle = 'rgba(40,40,40,.45)'; ctx.lineWidth = 0.8; ov._strokeLines(ctx, GEO.states); ov._strokeLines(ctx, GEO.prov); ctx.lineWidth = 1.2; ov._strokeLines(ctx, GEO.intl);
  // live freehand stroke
  if (stroke && stroke.length > 1) {
    ov.pathLonLat(ctx, stroke, false); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
    ctx.globalAlpha = 0.45; ov.pathLonLat(ctx, stroke, true); ctx.fillStyle = colorNow(); ctx.fill(); ctx.globalAlpha = 1;
  }
  // place preview
  if (hover && tool === 'place') {
    const [x, y] = ov.project(...hover); const r = ov.pxPerMile(hover[1]) * 140 * size;
    ctx.strokeStyle = '#fff'; ctx.setLineDash([6, 5]); ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(x, y, r * 1.8, r * 0.85, -0.45, 0, 7); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.restore();
  ov.drawLabels(ctx, {});
}

function legend() {
  const el = $('ol-legend'); const o = cur(); if (!o) return;
  if (layer === 'categorical') el.innerHTML = `<b style="font-weight:500">Categorical</b>${[0, 1, 2, 3, 4, 5].map(l => `<span><i style="background:${CAT_COLORS[l]}"></i>${CAT_SHORT[l]}</span>`).join('')}`;
  else el.innerHTML = `<b style="font-weight:500">${layer[0].toUpperCase() + layer.slice(1)} probabilities</b>${PROB_LEVELS[layer].filter(p => (o[layer] || []).some(c => c.p === p) || p <= 15).map(p => `<span><i style="background:${PROB_COLORS[layer][p]}"></i>${p}%</span>`).join('')}<span><i style="background:repeating-linear-gradient(135deg,#ddd 0 2px,#333 2px 4px)"></i>SIG</span>`;
}

function headerText() {
  if (src?.header) { src.header(cur()); return; }
  const o = cur(), sc = app.sim.scenario; const r = outlookRisk(o);
  const d = o.date ? fmtDate(localToUtc(o.date, '12:00', 'Central'), 'Central') : '';
  const sg = o.sig?.tornado?.length ? Math.max(...o.sig.tornado.map(s => s.level)) : 0;
  $('ol-sub').textContent = `${d}  ·  Valid ${o.valid || '1200Z–1200Z'}  ·  ${RISK_NAMES[r]} Risk${sg ? ` · SIG ${sg}${sg > 1 ? ' · Significant Tornadoes Likely' : ' · Significant Tornadoes Possible'}` : ''}`;
  const f = o.forecaster || {}; const office = GEO.offices.find(x => x.id === f.office) || GEO.offices.reduce((b, x) => Math.hypot(x.lon - sc.region.lon, x.lat - sc.region.lat) < Math.hypot(b.lon - sc.region.lon, b.lat - sc.region.lat) ? x : b);
  $('ol-fc').textContent = `${f.name || 'Agent 1'} · ${f.experience || 'Forecaster'}`;
  $('ol-office').textContent = `K${office.id} · ${office.name}`;
}

export function renderSide() {
  if (!app.sim) return; const o = cur(); if (!o) return; headerText();
  const el = $('ol-side'); const r = outlookRisk(o); const sg = o.sig?.tornado?.length ? Math.max(...o.sig.tornado.map(s => s.level)) : 0;
  if (src?.side) { src.side(el, o, editing); return; }
  if (!editing) {
    el.innerHTML = `<div><h2>Forecaster Discussion</h2><div class="by">${esc(o.forecaster?.name || '')} · ${esc(o.forecaster?.experience || '')} · issued 1200Z</div></div>
      <div class="disc">${esc(o.discussion || 'No discussion written.')}</div><div class="grow"></div><hr>
      <div class="kv"><span>Risk</span><b style="color:${RISK_TEXT[r]}">${RISK_NAMES[r]}</b><span>Setup</span><b>${esc(o.setup || '')}</b><span>Significant</span><b>${sg ? 'SIG ' + sg : 'None'}</b><span>Timing (local)</span><b>${esc(o.timing || '')}</b>
      <span>Tornado max</span><b>${Math.max(0, ...(o.tornado || []).map(c => c.p))}%</b><span>Wind max</span><b>${Math.max(0, ...(o.wind || []).map(c => c.p))}%</b><span>Hail max</span><b>${Math.max(0, ...(o.hail || []).map(c => c.p))}%</b></div><hr>
`;
    return;
  }
  const f = o.forecaster || (o.forecaster = { name: 'Agent 1', experience: 'Forecaster', office: '' });
  el.innerHTML = `<div><h2>How to edit</h2><ol class="steps"><li>Pick a map above: <b>Categorical</b>, Tornado, Wind or Hail.</li><li>Pick a color in the bar on the map. <b>TSTM</b> marks where ordinary scattered thunderstorms can pop up.</li><li><b>Draw</b> an area with your mouse, or <b>Place</b> a ready-made one.</li><li>Your changes save as you go. Press <b>Restart the day</b> so new storms form in your areas.</li></ol></div>
    <p class="note ok" id="fd-saved">Changes save automatically.</p>
    <div class="btnrow"><button class="btn pri" id="fd-restart">Restart the day with this outlook</button></div>
    <p class="note" id="fd-msg">${esc(msg)}</p><hr>
    <label class="field">Forecast discussion<textarea id="fd-disc" rows="7">${esc(o.discussion || '')}</textarea></label>
    <div class="btnrow" style="margin-top:-4px"><button class="btn" id="fd-write">Write it for me</button></div>
    <details class="more"><summary>Forecaster and details</summary>
      <label class="field">Name<input id="fd-name" value="${esc(f.name)}"></label>
      <div class="grid2"><label class="field">Experience<select id="fd-exp">${EXPERIENCE.map(x => `<option ${x === f.experience ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="field">Office<select id="fd-office"><option value="">Nearest</option>${GEO.offices.map(x => `<option value="${x.id}" ${x.id === f.office ? 'selected' : ''}>${x.id} · ${esc(x.name)}</option>`).join('')}</select></label></div>
      <div class="grid2"><label class="field">Forecast date<input id="fd-date" type="date" value="${esc(o.date)}"></label><label class="field">Timing (local)<input id="fd-timing" value="${esc(o.timing || '')}"></label></div>
      <label class="field">Setup<select id="fd-setup">${SETUPS.map(x => `<option ${x === o.setup ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    </details>
    <div class="btnrow"><button class="btn" id="fd-auto">Start over from the scenario</button><button class="btn" id="fd-revert">Undo all my edits</button></div>`;
  const bind = (id, fn) => $(id).addEventListener('input', e => { fn(e.target.value); commit(true); });
  bind('fd-name', v => { f.name = v; headerText(); }); bind('fd-exp', v => { f.experience = v; headerText(); }); bind('fd-office', v => { f.office = v; headerText(); });
  bind('fd-date', v => { o.date = v; headerText(); }); bind('fd-setup', v => o.setup = v);
  bind('fd-timing', v => o.timing = v); bind('fd-disc', v => o.discussion = v);
  $('fd-write').onclick = () => { draft.risk = outlookRisk(draft); draft.discussion = discussionText(draft, app.sim.scenario); $('fd-disc').value = draft.discussion; commit(true); };
  $('fd-restart').onclick = () => {
    commit(true);
    // the day now centers on the redrawn outlook (map framing, chasers, forecast office)
    const bb = _obb(app.sim.outlook); if (bb) app.sim.scenario.region = { ...app.sim.scenario.region, lon: +((bb[0] + bb[2]) / 2).toFixed(3), lat: +((bb[1] + bb[3]) / 2).toFixed(3) };
    app.sim.reset(); app.bus.emit('reset'); note('Restarted. Storms will now form inside your risk areas. Go to Radar and press Play.'); };
  $('fd-auto').onclick = () => { push(); draft = regenOutlook(); changed(); note('Rebuilt from the scenario.'); };
  $('fd-revert').onclick = () => { if (!original) return; push(); draft = clone(original); changed(); note('Put back the outlook you had before editing. Use Undo to bring your edits back.'); };
}
// Every edit is applied to the scenario immediately (and picked up by the autosave).
function commit(silent = true) { if (!draft) return; draft.risk = outlookRisk(draft); if (src) src.set(clone(draft)); else setOutlook(clone(draft), silent); saved(); }
function saved() { const e = $('fd-saved'); if (e) { e.textContent = '✓ Saved automatically'; e.classList.add('ok'); } }
function note(t) { msg = t; const e = $('fd-msg'); if (e) e.textContent = t; }

function tools() {
  const el = $('ol-tools'); const lv = levelsFor(layer);
  const sw = lv.map(([v, short, name, col]) => `<button class="sw${!sig && v === level ? ' on' : ''}" data-lv="${v}" title="${esc(name || short)}"><i style="background:${col}"></i>${short}</button>`).join('')
    + (layer !== 'categorical' ? `<button class="sw${sig ? ' on' : ''}" data-sig="1" title="Significant (hatched)"><i style="background:repeating-linear-gradient(135deg,#ddd 0 2px,#333 2px 4px)"></i>SIG</button>` : '');
  el.innerHTML = `<div class="tl-row">${sw}</div>
    <div class="tl-row">${TOOLS.map(([k, l]) => `<button class="tb${k === tool ? ' on' : ''}" data-tool="${k}">${l}</button>`).join('')}
      ${tool === 'place' ? `<span class="sz">Size ${[[0.6, 'S'], [1, 'M'], [1.5, 'L']].map(([v, t]) => `<button class="tb${v === size ? ' on' : ''}" data-size="${v}">${t}</button>`).join('')}</span>` : ''}
      ${layer !== 'categorical' ? `<label class="tb" style="display:inline-flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" id="ot-cat" ${showCat ? 'checked' : ''}> Show categorical</label>` : ''}
      <span class="sep"></span><button class="tb" id="ot-undo" ${undo.length ? '' : 'disabled'}>↶ Undo</button><button class="tb" id="ot-clear">Clear this map</button></div>
    <div class="tl-hint">${esc(TOOLS.find(t => t[0] === tool)[2])}${tool === 'draw' ? ` Color: <b>${sig ? 'SIG hatch' : esc(lv.find(x => x[0] === level)?.[1] || '')}</b>` : ''}</div>`;
  el.querySelectorAll('[data-lv]').forEach(b => b.onclick = () => { level = +b.dataset.lv; sig = false; if (tool === 'erase' || tool === 'move') setTool('draw'); tools(); });
  el.querySelectorAll('[data-sig]').forEach(b => b.onclick = () => { sig = true; if (tool === 'erase' || tool === 'move') setTool('draw'); tools(); });
  el.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { setTool(b.dataset.tool); tools(); });
  el.querySelectorAll('[data-size]').forEach(b => b.onclick = () => { size = +b.dataset.size; tools(); });
  const oc = $('ot-cat'); if (oc) oc.onchange = e => { showCat = e.target.checked; };
  $('ot-undo').onclick = () => { if (undo.length) { draft = undo.pop(); changed(); } };
  $('ot-clear').onclick = () => { push(); if (layer === 'categorical') { draft.categorical.length = 0; draft.tstm = []; } else { target(false).length = 0; if (draft.sig) draft.sig[layer] = []; } changed(); };
}

function target(useSig = sig) {
  if (layer === 'categorical') return level === 0 ? (draft.tstm ||= []) : draft.categorical;
  if (useSig) { draft.sig ||= { tornado: [], wind: [], hail: [] }; return draft.sig[layer] ||= []; }
  return draft[layer] ||= [];
}
function push() { undo.push(clone(draft)); if (undo.length > 40) undo.shift(); }
function changed() { commit(true); tools(); legend(); renderSide(); headerText(); }

function finishStroke() {
  if (stroke.length < 4) return;
  // thin the stroke, then smooth it into a clean outline
  const step = Math.max(1, Math.floor(stroke.length / 60));
  const pts = stroke.filter((_, i) => i % step === 0);
  const ring = chaikin(pts, 2).map(p => [+p[0].toFixed(3), +p[1].toFixed(3)]);
  const b = polyBBox(ring); if (Math.abs(b[2] - b[0]) < 0.3 && Math.abs(b[3] - b[1]) < 0.3) return;
  push();
  if (layer === 'categorical') target().push(level === 0 ? { ring } : { level, ring });
  else if (sig) target(true).push({ level: 1, ring });
  else target().push({ p: level, ring });
  changed();
}
function place([lon, lat]) {
  push();
  const axis = app.sim.scenario.motion.dir - 20;
  if (sig && layer !== 'categorical') { const [r] = stampAreas('categorical', 1, lon, lat, axis, size * 0.5, Date.now()); target(true).push({ level: 1, ring: r.ring }); }
  else if (layer === 'categorical' && level === 0) target().push(...stampAreas('tstm', 0, lon, lat, axis, size, Date.now()));
  else target().push(...stampAreas(layer, level, lon, lat, axis, size, Date.now()));
  changed();
}
function erase([lon, lat]) {
  const lists = layer === 'categorical' ? [draft.categorical, (draft.tstm ||= [])] : [target(false), target(true)];
  let best = null;
  for (const arr of lists) arr.forEach((c, i) => { if (pointInPoly(lon, lat, c.ring)) { const rank = c.level ?? c.p ?? -1; if (!best || rank >= best.rank) best = { arr, i, rank }; } });
  if (!best) return; push(); best.arr.splice(best.i, 1); changed();
}
export function outlookKey(e) {
  if (!editing) return false;
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { if (undo.length) { draft = undo.pop(); changed(); } return true; }
  return false;
}
export const outlookMap = () => ov;
