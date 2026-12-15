// Scenario manager: create scenarios, save/load by name, export/import JSON.
import { app, loadScenario, snapshot } from '../app/state.js';
import { PRESETS, REGIONS, SETUPS, RISK_NAMES, makeScenario } from '../sim/scenario.js';
import { listSaved, saveScenario, deleteSaved, getSaved, exportJSON, parseImport, storageOK, prefs } from './storage.js';
import { esc, fmtClock, fmtDur } from '../util/core.js';
import { startTool } from '../views/radarView.js';

const $ = id => document.getElementById(id);
let form = null, status = '', confirmName = null;

function formFrom(sc) {
  return { preset: '', name: sc.name, seed: sc.seed, date: sc.date, start: sc.start, zone: sc.zone, durationH: sc.durationH, lon: sc.region.lon, lat: sc.region.lat, risk: sc.risk, setup: sc.setup, dir: sc.motion.dir, spd: sc.motion.spd, stormScale: sc.stormScale, autoWarn: sc.autoWarn, background: sc.background || 'auto' };
}

export function openScenarios() {
  if (!form) form = formFrom(app.sim.scenario);
  render(); $('modal').hidden = false;
}
export function closeScenarios() { $('modal').hidden = true; confirmName = null; }

function render() {
  const f = form; const saved = listSaved(); const cur = app.sim.scenario;
  const regionSel = REGIONS.find(r => Math.abs(r[1] - f.lon) < 0.01 && Math.abs(r[2] - f.lat) < 0.01);
  $('mbox').innerHTML = `<div class="mhead"><h2>Scenarios</h2><button class="btn" id="sc-x">Close</button></div>
  <div class="mcols"><div class="mcol"><h3>New scenario</h3>
    <label class="field">Start from<select id="sc-preset"><option value="">Custom</option>${PRESETS.map((p, i) => `<option value="${i}" ${String(i) === f.preset ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label class="field">Scenario name<input id="sc-name" value="${esc(f.name)}" maxlength="80"></label>
    <div class="grid3"><label class="field">Date<input id="sc-date" type="date" value="${esc(f.date)}"></label>
      <label class="field">Start time<input id="sc-start" type="time" value="${esc(f.start)}"></label>
      <label class="field">Time zone<select id="sc-zone">${['Eastern', 'Central', 'Mountain', 'Pacific'].map(z => `<option ${z === f.zone ? 'selected' : ''}>${z}</option>`).join('')}</select></label></div>
    <div class="grid2"><label class="field">Region<select id="sc-region"><option value="">Custom (${f.lon.toFixed(2)}, ${f.lat.toFixed(2)})</option>${REGIONS.map(([n, lo, la]) => `<option value="${n}" ${regionSel?.[0] === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div class="field">&nbsp;<button class="btn" id="sc-pick">Pick on map</button></div></div>
    <div class="grid2"><label class="field">Risk level<select id="sc-risk">${[1, 2, 3, 4, 5].map(r => `<option value="${r}" ${r === +f.risk ? 'selected' : ''}>${RISK_NAMES[r]}</option>`).join('')}</select></label>
      <label class="field">Setup<select id="sc-setup">${SETUPS.map(s => `<option ${s === f.setup ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    <details class="more"><summary>More options (seed, storm motion, length, coverage)</summary>
    <div class="grid2"><label class="field">Seed (same seed = same storms)<input id="sc-seed" type="number" value="${f.seed}"></label>
      <div class="field">&nbsp;<button class="btn" id="sc-dice">Random seed</button></div></div>
    <div class="grid3"><label class="field">Storm motion (° toward)<input id="sc-dir" type="number" min="0" max="359" value="${f.dir}"></label>
      <label class="field">Storm speed (mph)<input id="sc-spd" type="number" min="10" max="80" value="${f.spd}"></label>
      <label class="field">Length (hours)<input id="sc-dur" type="number" min="2" max="16" value="${f.durationH}"></label></div>
    <div class="grid2"><label class="field">Storm coverage<select id="sc-scale">${[[0.6, 'Isolated'], [1, 'Normal'], [1.4, 'Busy'], [2, 'Outbreak']].map(([v, t]) => `<option value="${v}" ${+f.stormScale === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="field">Other weather<select id="sc-bg">${[['auto', 'Surprise me'], ['none', 'None'], ['scattered', 'Scattered thunderstorms (TSTM areas)'], ['rain', 'Large area of light rain'], ['both', 'Both']].map(([v, t]) => `<option value="${v}" ${f.background === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <div class="grid2"><label class="field"><span>&nbsp;</span><span style="padding-top:8px"><input type="checkbox" id="sc-auto" ${f.autoWarn ? 'checked' : ''}> Automatic warnings</span></label></div>
    </details>
    <div class="btnrow"><button class="btn pri" id="sc-create">Create and load</button></div>
    <p class="note">All storms, warnings and outlooks are fictional and generated from the seed.</p>
  </div>
  <div class="mcol"><h3>Save current scenario</h3>
    <p class="note">Current: <b>${esc(cur.name)}</b> · at ${fmtClock(app.sim.utc(), app.zone)} · ${cur.events.length} manual edit${cur.events.length === 1 ? '' : 's'}${cur.outlook ? ' · custom outlook' : ''}</p>
    <div class="grid2" style="grid-template-columns:1fr auto;align-items:end"><label class="field">Save as<input id="sv-name" value="${esc(confirmName || cur.name)}" maxlength="80"></label>
      <div class="field"><button class="btn pri" id="sv-save">${confirmName ? 'Overwrite' : 'Save'}</button></div></div>
    <p class="note">Your current session is saved automatically and comes back when you reopen the page. Use Save to keep a named copy.</p>
    <p class="note ${/fail|not|could/i.test(status) ? 'bad' : 'ok'}" id="sc-status">${esc(status)}</p>
    ${storageOK ? '' : '<p class="note bad">This browser is blocking local storage, so saves will not persist. Use Export to keep a copy.</p>'}
    <h3 style="margin-top:14px">Saved scenarios (${saved.length})</h3>
    ${saved.length ? saved.map(s => `<div class="saved"><b>${esc(s.name)}</b><small>${esc(s.date)} · ${RISK_NAMES[s.risk] || ''} · ${esc(s.setup)}${s.simTime ? ` · resumes at +${fmtDur(s.simTime)}` : ''} · saved ${new Date(s.savedAt).toLocaleString()}</small>
      <div class="btnrow"><button class="btn" data-load="${esc(s.name)}">Load</button><button class="btn" data-restart="${esc(s.name)}" title="Load from the start">From start</button><button class="btn danger" data-del="${esc(s.name)}">Delete</button></div></div>`).join('') : '<p class="note">No saved scenarios yet.</p>'}
    <h3 style="margin-top:14px">Export / import</h3>
    <div class="btnrow"><button class="btn" id="ex-show">Show current as JSON</button><button class="btn" id="ex-copy">Copy JSON</button></div>
    <label class="field" style="margin-top:8px">Paste scenario JSON<textarea id="im-text" rows="4" placeholder='{"app":"tornadic-earth-sim", ...}'></textarea></label>
    <div class="btnrow"><button class="btn" id="im-load">Load pasted JSON</button><label class="btn" style="display:inline-flex;align-items:center">Open file…<input type="file" id="im-file" accept=".json,application/json" hidden></label></div>
  </div></div>`;
  bind();
}

function readForm() {
  const v = id => $(id).value;
  Object.assign(form, { name: v('sc-name').trim() || 'Untitled scenario', seed: +v('sc-seed') || 1, date: v('sc-date'), start: v('sc-start') || '13:00', zone: v('sc-zone'), risk: +v('sc-risk'), setup: v('sc-setup'), dir: +v('sc-dir') || 60, spd: +v('sc-spd') || 40, durationH: Math.min(16, Math.max(2, +v('sc-dur') || 8)), stormScale: +v('sc-scale'), autoWarn: $('sc-auto').checked, background: $('sc-bg').value });
}
function bind() {
  $('sc-x').onclick = closeScenarios;
  $('modal').onclick = e => { if (e.target.id === 'modal') closeScenarios(); };
  $('sc-preset').onchange = e => { const i = e.target.value; if (i === '') { form.preset = ''; return; } const p = makeScenario(PRESETS[+i]); form = formFrom(p); form.preset = i; render(); };
  $('sc-dice').onclick = () => { readForm(); form.seed = Math.floor(Math.random() * 999999); render(); };
  $('sc-region').onchange = e => { readForm(); const r = REGIONS.find(x => x[0] === e.target.value); if (r) { form.lon = r[1]; form.lat = r[2]; } render(); };
  $('sc-pick').onclick = () => {
    readForm(); closeScenarios(); app.bus.emit('goto', 'radar');
    startTool({ kind: 'pick', label: 'Click the map to place the scenario centre · Esc cancels', cb: (lon, lat) => { form.lon = +lon.toFixed(2); form.lat = +lat.toFixed(2); openScenarios(); } });
  };
  $('sc-create').onclick = () => {
    readForm();
    const sc = makeScenario({ name: form.name, seed: form.seed, date: form.date, start: form.start, zone: form.zone, durationH: form.durationH, region: { lon: form.lon, lat: form.lat }, risk: form.risk, setup: form.setup, motion: { dir: form.dir, spd: form.spd }, stormScale: form.stormScale, autoWarn: form.autoWarn, background: form.background });
    loadScenario(sc); status = `Loaded “${sc.name}”.`; closeScenarios();
  };
  $('sv-save').onclick = () => {
    const name = $('sv-name').value.trim(); if (!name) { status = 'Give the scenario a name first.'; render(); return; }
    if (getSaved(name) && confirmName !== name) { confirmName = name; status = `“${name}” already exists. Press Overwrite to replace it.`; render(); return; }
    const snap = snapshot(name); const ok = saveScenario(snap);
    if (ok) { app.sim.scenario.name = name; prefs.set({ last: name }); status = `Saved “${name}” at ${fmtClock(app.sim.utc(), app.zone)}.`; app.bus.emit('renamed'); }
    else status = 'Save failed: browser storage is unavailable or full. Use Copy JSON instead.';
    confirmName = null; render();
  };
  document.querySelectorAll('[data-load]').forEach(b => b.onclick = () => { const s = getSaved(b.dataset.load); if (s) { loadScenario(s, { resume: true }); prefs.set({ last: s.name }); closeScenarios(); } });
  document.querySelectorAll('[data-restart]').forEach(b => b.onclick = () => { const s = getSaved(b.dataset.restart); if (s) { loadScenario({ ...s, simTime: 0 }); closeScenarios(); } });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    if (b.dataset.armed) { deleteSaved(b.dataset.del); status = `Deleted “${b.dataset.del}”.`; render(); }
    else { b.dataset.armed = 1; b.textContent = 'Confirm delete'; }
  });
  $('ex-show').onclick = () => { $('im-text').value = exportJSON(snapshot()); };
  $('ex-copy').onclick = async () => { const t = exportJSON(snapshot()); $('im-text').value = t; try { await navigator.clipboard.writeText(t); setStatus('Copied scenario JSON to the clipboard.'); } catch { $('im-text').select(); setStatus('Copy was blocked here. The JSON is selected in the box below. Copy it manually.'); } };
  $('im-load').onclick = () => importText($('im-text').value);
  $('im-file').onchange = async e => { const f = e.target.files[0]; if (f) importText(await f.text()); };
}
function setStatus(t) { status = t; const e = $('sc-status'); if (e) { e.textContent = t; e.className = 'note ' + (/blocked|fail|not/i.test(t) ? 'bad' : 'ok'); } }
function importText(t) {
  try { const sc = parseImport(t); loadScenario(sc, { resume: true }); status = `Imported “${sc.name}”.`; closeScenarios(); }
  catch (err) { setStatus('Could not import: ' + err.message); }
}
app.bus.on('scenario', () => { form = null; });
