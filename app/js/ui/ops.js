// Operations drawer: storm list/details, warnings (incl. manual issuance), tornadoes, event log.
import { app } from '../app/state.js';
import { esc, compass, fmtClock, fmtDate, fmtCountdown, fmtDur, localParts } from '../util/core.js';
import { describeLocation, nearTown, GEO } from '../geo/geodata.js';
import { stormCategory, maxDbz, mesoPos, HOOK_NAMES } from '../sim/storms.js';
import { WTYPES, wkey } from '../sim/warnings.js';
import { WATCH_TYPES, MD_COLOR } from '../sim/watches.js';
import { formatCounties } from '../geo/geodata.js';
import { efFromWind, dmgEF, EF_COLORS, EF_LABEL } from '../sim/tornadoes.js';
import { lightningStats } from '../sim/lightning.js';
import { select, centerOn, startTool, setFollow } from '../views/radarView.js';
import { openSurvey } from '../views/survey.js';

const $ = id => document.getElementById(id);
let tab = 'storms', pressed = false, lastHtml = '', openItem = null;
const CAT_COLOR = { rain: '#3a8a5a', tornadic: '#ff3b3b', rotating: '#ffd21a', severe: '#ff9a3a', strong: '#4aa8ff', weak: '#666' };

export function initOps() {
  document.querySelectorAll('#ops-tabs button[data-tab]').forEach(b => b.onclick = () => setTab(b.dataset.tab));
  $('ops-x').onclick = () => openOps(false);
  const body = $('ops-body');
  body.addEventListener('pointerdown', () => pressed = true);
  window.addEventListener('pointerup', () => setTimeout(() => pressed = false, 60));
  body.addEventListener('click', onAction);
  body.addEventListener('change', e => { if (e.target.id === 'mw-type') syncForm(); });
  app.bus.on('select', sel => { if (sel) { openOps(true); setTab(sel.kind === 'storm' ? 'storms' : sel.kind === 'warning' ? 'warnings' : 'tornadoes'); } else render(true); });
}
export function openOps(on = !app.opsOpen) {
  app.opsOpen = on; $('ops').hidden = !on; $('btn-ops').classList.toggle('on', on); if (on) render(true);
}
export function setTab(t) { tab = t; document.querySelectorAll('#ops-tabs button[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); renderStatic(); render(true); }

function renderStatic() {
  const st = $('ops-static'); const host = $('ops-body');
  host.innerHTML = `<div id="ops-dyn"></div><div id="ops-static"></div>`;
  const s = $('ops-static');
  if (tab === 'warnings') {
    s.innerHTML = `<div class="sec detail"><h2 style="font-size:14px">Issue a warning manually</h2>
      <div class="grid2"><label class="field">Type<select id="mw-type">
        <option value="TOR|radar">Tornado Warning (radar)</option><option value="TOR|observed">Tornado Warning (observed)</option>
        <option value="TOR|pds">PDS Tornado Warning</option><option value="TOR|emergency">Tornado Emergency</option>
        <option value="SVR">Severe Thunderstorm Warning</option><option value="SMW">Special Marine Warning</option><option value="FFW">Flash Flood Warning</option><option value="SPS">Special Weather Statement</option></select></label>
      <label class="field">Duration (min)<input id="mw-dur" type="number" min="5" max="360" value="30"></label></div>
      <div class="grid2"><label class="field">Issuing office<select id="mw-office"><option value="">Nearest office</option>${GEO.offices.map(o => `<option value="${o.id}">${o.id} · ${esc(o.name)}</option>`).join('')}</select></label>
      <label class="field">Attach to storm<select id="mw-storm"><option value="">None</option>${app.sim.storms.filter(s => s.intensity > 0.2).map(s => `<option value="${s.id}">${s.id} · ${esc(nearTown(s.lon, s.lat))}</option>`).join('')}</select></label></div>
      <label class="field">Description<textarea id="mw-desc" placeholder="e.g. Spotters reported a wall cloud with rapid rotation."></textarea></label>
      <div class="btnrow"><button class="btn pri" data-act="draw-warning">Draw polygon on map</button></div>
      <p class="note">Click corners on the radar map, then double-click or press Enter. Manual warnings are saved with the scenario.</p></div>`;
    if (app.selected?.kind === 'storm') $('mw-storm').value = app.selected.id;
    syncForm();
  } else if (tab === 'storms') {
    s.innerHTML = `<div class="sec detail"><h2 style="font-size:14px">Add a storm</h2><div class="btnrow">
      <button class="btn" data-act="spawn" data-type="supercell">Spawn supercell</button><button class="btn" data-act="spawn" data-type="multicell">Spawn multicell</button><button class="btn" data-act="spawn" data-type="line">Spawn line segment</button></div>
      <div class="btnrow" style="margin-top:6px"><button class="btn" data-act="spawn" data-type="pulse" data-sev="0">Spawn small storm</button><button class="btn" data-act="spawn" data-type="multicell" data-sev="0">Spawn non-severe cluster</button></div>
      <p class="note">Small storms and non-severe clusters bring rain and lightning but never reach severe strength. Then click the map where it should form. It moves with the scenario's storm motion and is saved with the scenario.</p>
      <label class="field" style="margin-top:6px"><span><input type="checkbox" id="auto-warn" ${app.sim.scenario.autoWarn ? 'checked' : ''}> Automatic warnings from simulated storms</span></label></div>`;
    $('auto-warn').onchange = e => { app.sim.scenario.autoWarn = e.target.checked; };
  } else s.innerHTML = '';
}
function syncForm() { const v = $('mw-type')?.value || ''; const d = $('mw-dur'); if (!d) return; d.value = v.startsWith('TOR') ? 30 : v === 'SVR' ? 45 : v === 'FFW' ? 180 : v === 'SMW' ? 45 : 45; }

export function render(force) {
  if (!app.opsOpen || !app.sim) return;
  if (!$('ops-dyn')) renderStatic();
  if (pressed && !force) return;
  const html = tab === 'storms' ? stormsHtml() : tab === 'warnings' ? warningsHtml() : tab === 'tornadoes' ? tornadoesHtml() : tab === 'watches' ? watchesHtml() : logHtml();
  if (html !== lastHtml || force) { $('ops-dyn').innerHTML = html; lastHtml = html; }
}

const z = () => app.zone;
const kv = rows => `<div class="kv">${rows.filter(Boolean).map(([k, v]) => `<span>${esc(k)}</span><b>${esc(v)}</b>`).join('')}</div>`;

function stormsHtml() {
  const sim = app.sim; const sel = app.selected?.kind === 'storm' ? sim.stormById.get(app.selected.id) : null;
  let h = '';
  if (sel) {
    const tor = sel.tornadoId ? sim.tornadoById.get(sel.tornadoId) : null;
    const ws = sim.activeWarnings().filter(w => w.stormId === sel.id);
    const vrot = Math.round((22 + 78 * sel.meso) * (0.6 + 0.4 * sel.intensity) + (tor ? tor.wind * 0.3 : 0));
    h += `<div class="detail"><h2>Storm ${sel.id} <small style="color:${CAT_COLOR[stormCategory(sel)]};font-size:12px">${stormCategory(sel)}${sel.alive ? '' : ' · dissipated'}</small></h2>${kv([
      ['Type', { line: 'Squall line segment', pulse: 'Pop-up thunderstorm', stratiform: 'Area of light rain', multicell: 'Multicell cluster', supercell: 'Supercell' }[sel.type] || sel.type], ['Shape', sel.type === 'supercell' ? `${{ classic: 'Classic', hp: 'Heavy-rain (HP)', lp: 'Low-rain (LP)' }[sel.shape.style]} · ${HOOK_NAMES[sel.shape.hook]}` : sel.type === 'line' ? 'Part of a squall line' : sel.type === 'stratiform' ? 'Widespread light rain' : sel.type === 'pulse' ? 'Single cell' : `Cluster of ${sel.shape.blobs.length} cells`], ['Location', describeLocation(sel.lon, sel.lat)],
      ['Motion', `${compass(sel.dir)} (${Math.round(sel.dir)}°) at ${Math.round(sel.spd)} mph`], ['Max reflectivity', `${maxDbz(sel)} dBZ`],
      ['Rotation', sel.meso > 0.25 ? `${Math.round(sel.meso * 100)}% · Vrot ≈ ${vrot} kt` : 'none'], ['Max hail (est.)', `${sel.hail.toFixed(2)} in`],
      ['Max gust (est.)', `${sel.gust} mph`], ['Lightning', `${Math.round(sel.flashRate)} flashes / min`],
      ['Tornado', tor ? `${tor.id} · ${tor.wind} mph (${EF_LABEL(efFromWind(tor.wind))} strength)` : 'none'],
      ['Tornadoes produced', String(sel.tornadoCount)], ['Age', fmtDur(sim.t - sel.born)],
      ['Warnings', ws.length ? ws.map(w => `${w.id} ${WTYPES[wkey(w)].short}`).join(', ') : 'none'],
    ])}<div class="btnrow"><button class="btn" data-act="center" data-lon="${sel.lon}" data-lat="${sel.lat}">Center</button>
      ${sel.alive && !sel.tornadoId ? `<button class="btn" data-act="force-tor" data-id="${sel.id}">Force tornado</button>` : ''}
      ${sel.alive ? `<button class="btn" data-act="warn-storm" data-id="${sel.id}">Tornado warning for this storm</button>` : ''}</div></div>`;
  }
  const list = sim.storms.filter(s => s.intensity > 0.15 && s.type !== 'stratiform' && !(s.type === 'pulse' && s.intensity < 0.5)).sort((a, b) => (b.meso * 2 + b.intensity + (b.tornadoId ? 3 : 0)) - (a.meso * 2 + a.intensity + (a.tornadoId ? 3 : 0)));
  h += `<div class="sec"><h3>${list.length} active storms · ${sim.plan.length} more forecast to form</h3>`;
  h += list.length ? list.map(s => `<div class="item${sel?.id === s.id ? ' sel' : ''}" data-act="sel" data-kind="storm" data-id="${s.id}" style="border-left-color:${CAT_COLOR[stormCategory(s)]}">
      <b>${s.id}</b><span>${esc(nearTown(s.lon, s.lat))}</span><span class="tag">${maxDbz(s)} dBZ</span>
      <small>${stormCategory(s)} · ${compass(s.dir)} ${Math.round(s.spd)} mph${s.meso > 0.3 ? ` · rotation ${Math.round(s.meso * 100)}%` : ''}${s.tornadoId ? ' · TORNADO' : ''}</small></div>`).join('') : '<div class="empty">No storms yet. Press play, or spawn one.</div>';
  return h + '</div>';
}

function warningText(w) {
  const sim = app.sim; const info = WTYPES[wkey(w)];
  const head = w.tag === 'emergency' ? `TORNADO EMERGENCY FOR ${(w.emergencyFor || '').toUpperCase()}` : info.name.toUpperCase();
  return `*** SIMULATED — NOT A REAL WARNING ***
${head}
National Weather Service ${w.office.name} (simulated)
Issued ${fmtClock(sim.utc(w.issued), z())} · Expires ${fmtClock(sim.utc(w.expires), z())}

For: ${w.counties}
${w.loc ? `\nAt ${fmtClock(sim.utc(w.issued), z())}, ${w.type === 'TOR' ? (w.tag === 'radar' ? 'a severe thunderstorm capable of producing a tornado' : 'a confirmed tornado') : w.type === 'SVR' ? 'a severe thunderstorm' : w.type === 'FFW' ? 'heavy rain' : w.type === 'SMW' ? 'a strong thunderstorm over the water' : 'a strong thunderstorm'} was located ${w.loc}${w.motion ? `, moving ${w.motion}` : ''}.\n` : ''}
HAZARD...${w.hazard}
SOURCE...${w.source}
IMPACT...${w.impact}${w.towns.length ? `\n\nLocations impacted include ${w.towns.join(', ')}.` : ''}${w.note ? `\n\n${w.note}` : ''}${w.upgrades.length ? `\n\nUpgrades: ${w.upgrades.map(u => `${fmtClock(sim.utc(u.t), z())} ${WTYPES[u.from].short}→${WTYPES[u.to].short}`).join(', ')}` : ''}`;
}

function warningsHtml() {
  const sim = app.sim; const sel = app.selected?.kind === 'warning' ? sim.warningById.get(app.selected.id) : null;
  let h = '';
  if (sel) {
    const info = WTYPES[wkey(sel)];
    h += `<div class="detail" style="border-left:5px solid ${info.color}"><h2>${esc(info.name)} <small style="color:var(--dim)">${sel.id}</small></h2>${kv([
      ['Status', sel.status === 'active' ? `active · expires in ${fmtCountdown(sel.expires - sim.t)}` : sel.status],
      ['Issued', fmtClock(sim.utc(sel.issued), z())], ['Expires', fmtClock(sim.utc(sel.expires), z())],
      ['Office', `${sel.office.id} · ${sel.office.name} · Agent ${sel.agent}`], ['Source', sel.manual ? 'Manual (user)' : 'Automatic'],
      ['Storm', sel.stormId || '—'], ['Tornado', sel.tornadoId || '—'],
    ])}<div class="wtext">${esc(warningText(sel))}</div>
    <div class="btnrow"><button class="btn" data-act="center-poly" data-id="${sel.id}">Center</button>${sel.status === 'active' ? `<button class="btn danger" data-act="cancel" data-id="${sel.id}">Cancel warning</button>` : ''}</div></div>`;
  }
  const act = sim.activeWarnings().sort((a, b) => WTYPES[wkey(b)].rank - WTYPES[wkey(a)].rank || b.issued - a.issued);
  h += `<div class="sec"><h3>${act.length} active · ${sim.warnings.length} issued this scenario</h3>`;
  h += act.length ? act.map(w => `<div class="item${sel?.id === w.id ? ' sel' : ''}" data-act="sel" data-kind="warning" data-id="${w.id}" style="border-left-color:${WTYPES[wkey(w)].color}">
      <b>${WTYPES[wkey(w)].short}</b><span>${esc(w.counties.split(';')[0])}</span><span class="tag">${fmtCountdown(w.expires - sim.t)}</span>
      <small>${esc(WTYPES[wkey(w)].name)} · ${w.office.id}${w.manual ? ' · manual' : ''}</small></div>`).join('') : '<div class="empty">No active warnings.</div>';
  return h + '</div>';
}

function tornadoesHtml() {
  const sim = app.sim; const sel = app.selected?.kind === 'tornado' ? sim.tornadoById.get(app.selected.id) : null;
  let h = '';
  if (sel) {
    const e = efFromWind(sel.wind);
    h += `<div class="detail" style="border-left:5px solid ${EF_COLORS[Math.max(0, dmgEF(sel))]}"><h2>Tornado ${sel.id} <small style="color:var(--dim)">${sel.active ? 'on the ground' : 'lifted'}</small></h2>${kv([
      ['Location', sel.active ? describeLocation(sel.lon, sel.lat) : `ended near ${sel.town}`],
      sel.active && ['Estimated wind', `${sel.wind} mph (${EF_LABEL(e)} strength)`], ['Peak wind so far', `${sel.maxWind} mph`],
      ['Damage rating', EF_LABEL(dmgEF(sel)) + (sel.active ? ' (preliminary)' : '')], sel.active && ['Width', `${sel.width} yd`],
      ['Max width', `${sel.maxWidth} yd`], ['Path length', `${sel.pathMi.toFixed(1)} mi`], sel.active && ['Motion', `${compass(sel.dir)} at ${Math.round(sel.spd)} mph`],
      ['Buildings hit', String(sel.buildings)], ['Touched down', fmtClock(sim.utc(sel.start), z())], !sel.active && ['Lifted', fmtClock(sim.utc(sel.end), z())],
      ['Parent storm', sel.stormId], ['Warning', sel.warningId || 'unwarned'], ['Visibility', sel.rainWrapped ? 'rain-wrapped' : 'visible'],
    ])}<div class="btnrow"><button class="btn" data-act="center" data-lon="${sel.lon}" data-lat="${sel.lat}">Center</button>${!sel.active ? `<button class="btn pri" data-act="survey" data-id="${sel.id}">Damage survey</button>` : ''}</div></div>`;
  }
  const act = sim.activeTornadoes(), past = sim.tornadoes.filter(t => !t.active).reverse();
  const row = t => `<div class="item${sel?.id === t.id ? ' sel' : ''}" data-act="sel" data-kind="tornado" data-id="${t.id}" style="border-left-color:${EF_COLORS[Math.max(0, t.active ? efFromWind(t.wind) : dmgEF(t))]}">
    <b>${t.id}</b><span>${esc(t.town)}</span><span class="tag">${t.active ? t.wind + ' mph' : EF_LABEL(dmgEF(t))}</span>
    <small>${t.active ? `on ground ${fmtDur(sim.t - t.start)} · ${t.pathMi.toFixed(1)} mi` : `${t.pathMi.toFixed(1)} mi · ${t.maxWidth} yd · ${fmtClock(sim.utc(t.start), z())}`}</small></div>`;
  h += `<div class="sec"><h3>${act.length} on the ground</h3>${act.length ? act.map(row).join('') : '<div class="empty">No tornadoes on the ground.</div>'}</div>`;
  h += `<div class="sec"><h3>${past.length} earlier today</h3>${past.slice(0, 60).map(row).join('')}</div>`;
  return h;
}

// ---- watches and mesoscale discussions ----
const SIM_TAG = '*** SIMULATED — NOT A REAL PRODUCT ***';
const part = (sim, t) => { const hr = localParts(sim.utc(t), z()).d.getUTCHours(); return hr < 12 ? 'morning' : hr < 18 ? 'afternoon' : 'evening'; };
function watchText(w) {
  const sim = app.sim; const T = WATCH_TYPES[w.kind]; const cs = w.counties.map(i => GEO.countyList[i]);
  const when = `${fmtClock(sim.utc(w.issued), z())} ${fmtDate(sim.utc(w.issued), z())}`;
  if (w.kind === 'FFA') return `${SIM_TAG}
FLOOD WATCH
National Weather Service
${when}

...FLOOD WATCH IN EFFECT THROUGH ${fmtClock(sim.utc(w.expires), z()).toUpperCase()}...

* WHAT...Flooding caused by excessive rainfall is possible.

* WHERE...Portions of ${w.area}.

* WHEN...Through ${fmtClock(sim.utc(w.expires), z())}.

* IMPACTS...Excessive runoff may result in flooding of rivers, creeks, streams, and other low-lying and flood-prone locations. Creeks and streams may rise out of their banks.

* ADDITIONAL DETAILS...${w.threats[0]}.

PRECAUTIONARY/PREPAREDNESS ACTIONS...
You should monitor later forecasts and be alert for possible Flood Warnings. Those living in areas prone to flooding should be prepared to take action should flooding develop.

Counties (${w.nCounties}): ${formatCounties(cs)}`;
  return `${SIM_TAG}
URGENT - IMMEDIATE BROADCAST REQUESTED
${T.name} Number ${w.num}
NWS Storm Prediction Center Norman OK
${when}
${w.pds ? '\nTHIS IS A PARTICULARLY DANGEROUS SITUATION\n' : ''}
The NWS Storm Prediction Center has issued a

* ${T.name} for portions of
  ${w.area}

* Effective this ${part(sim, w.issued)} from ${fmtClock(sim.utc(w.issued), z())} until ${fmtClock(sim.utc(w.expires), z())}.

* Primary threats include...
${w.threats.map(t => '  ' + t).join('\n')}

SUMMARY...${w.kind === 'TOA' ? 'Supercells capable of producing tornadoes, large hail and damaging winds are expected to develop and move across the watch area this ' + part(sim, w.issued) + '.' : 'Organized thunderstorms capable of large hail and damaging winds are expected to move across the watch area.'}

REMEMBER...A ${T.name} means conditions are favorable for ${w.kind === 'TOA' ? 'tornadoes and severe thunderstorms' : 'severe thunderstorms'} in and close to the watch area. Persons in these areas should be on the lookout for threatening weather conditions and listen for later statements and possible warnings.

Counties (${w.nCounties}): ${formatCounties(cs)}`;
}
function mdText(m) {
  const sim = app.sim; const U = t => { const d = new Date(sim.utc(t)); return String(d.getUTCDate()).padStart(2, '0') + String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + 'Z'; };
  const concern = m.kind === 'continues' ? `Tornado Watch ${m.watchNum}...` : m.kind === 'watch-unlikely' ? 'Severe potential...Watch unlikely' : `Severe potential...${m.pds ? 'PDS ' : ''}${WATCH_TYPES[m.watchKind].name} likely`;
  return `${SIM_TAG}
Mesoscale Discussion ${String(m.num).padStart(4, '0')}
NWS Storm Prediction Center Norman OK
${fmtClock(sim.utc(m.issued), z())} ${fmtDate(sim.utc(m.issued), z())}

Areas affected...${m.area[0].toUpperCase() + m.area.slice(1)}

Concerning...${concern}

Valid ${U(m.issued)} - ${U(m.expires)}
${m.prob != null ? `\nProbability of Watch Issuance...${m.prob} percent\n` : ''}
SUMMARY...${m.summary}`;
}
function watchesHtml() {
  const sim = app.sim; const ws = (sim.watches || []).slice().reverse(), ms = (sim.mds || []).slice().reverse();
  const act = ws.filter(w => w.status === 'active'), am = ms.filter(m => m.status === 'active');
  const row = (id, col, title, sub, text, dark) => `<div class="item witem${openItem === id ? ' sel' : ''}" data-act="wopen" data-id="${id}" style="border-left-color:${col}"><b style="color:${col}">${esc(title)}</b><small>${esc(sub)}</small>${openItem === id ? `<pre class="wtext">${esc(text)}</pre>` : ''}</div>`;
  const wrow = w => row(w.id, WATCH_TYPES[w.kind].color, `${w.pds ? 'PDS ' : ''}${WATCH_TYPES[w.kind].name}${w.num ? ' ' + w.num : ''}`, `${w.status === 'active' ? 'until ' + fmtClock(sim.utc(w.expires), z()) : 'expired'} · ${w.nCounties} counties · ${w.area}`, watchText(w));
  const mrow = m => row(m.id, MD_COLOR, `Mesoscale Discussion ${m.num}`, `${m.kind === 'watch-unlikely' ? 'Watch unlikely' : m.kind === 'continues' ? 'Watch ' + m.watchNum + ' continues' : `${WATCH_TYPES[m.watchKind].short.replace(' WATCH', '')} watch likely · ${m.prob}%`} · ${fmtClock(sim.utc(m.issued), z())} · ${m.area}`, mdText(m));
  const old = [...ws.filter(w => w.status !== 'active'), ...ms.filter(m => m.status !== 'active')].sort((a, b) => b.issued - a.issued).slice(0, 12);
  return `<div class="sec"><h3>${act.length} active watch${act.length === 1 ? '' : 'es'} · ${am.length} mesoscale discussion${am.length === 1 ? '' : 's'}</h3>
    ${act.map(wrow).join('')}${am.map(mrow).join('')}${!act.length && !am.length ? '<div class="empty">No watches or discussions yet. They are issued ahead of severe storms.</div>' : ''}</div>
    ${old.length ? `<div class="sec"><h3>Earlier</h3>${old.map(x => x.ring ? mrow(x) : wrow(x)).join('')}</div>` : ''}
    <p class="note" style="padding:0 12px">Click one to read it. Watches, discussions and all text here are simulated.</p>`;
}

function logHtml() {
  const sim = app.sim; const l = sim.logs.filter(e => e.kind !== 'CHASER').slice(-250).reverse(); const ls = lightningStats(sim);
  return `<div class="sec"><h3>${sim.logs.length} events · ${ls.flashPerMin} flashes/min total</h3>${l.map(e => `<div class="logline" data-act="ref" data-ref='${esc(JSON.stringify(e.ref))}'><time>${fmtClock(sim.utc(e.t), z()).replace(/ [A-Z]{3}$/, '')}</time><span>${esc(e.text)}</span></div>`).join('') || '<div class="empty">Nothing has happened yet.</div>'}</div>`;
}

function centerWatch(id) {
  const sim = app.sim; const w = (sim.watches || []).find(x => x.id === id), m = (sim.mds || []).find(x => x.id === id);
  let pts = w ? w.counties.map(i => [GEO.countyList[i].lon, GEO.countyList[i].lat]) : m ? m.ring : null; if (!pts?.length) return;
  const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]);
  setFollow(false); centerOn(c[0], c[1], 6.4);
}
export function showWatch(id) { openItem = id; openOps(true); setTab('watches'); centerWatch(id); }
export function selectRef(ref) {
  if (!ref) return;
  if (ref.watch || ref.md) { showWatch(ref.watch || ref.md); return; }
  if (ref.tornado) select({ kind: 'tornado', id: ref.tornado });
  else if (ref.warning) select({ kind: 'warning', id: ref.warning });
  else if (ref.storm) select({ kind: 'storm', id: ref.storm });
  const sim = app.sim;
  const t = ref.tornado && sim.tornadoById.get(ref.tornado), w = ref.warning && sim.warningById.get(ref.warning), s = ref.storm && sim.stormById.get(ref.storm);
  const p = t ? [t.lon, t.lat] : w ? w.poly[0] : s ? [s.lon, s.lat] : null;
  if (p) { setFollow(false); centerOn(p[0], p[1]); }
}

function onAction(e) {
  const el = e.target.closest('[data-act]'); if (!el) return; const sim = app.sim; const a = el.dataset.act;
  if (a === 'sel') select({ kind: el.dataset.kind, id: el.dataset.id });
  else if (a === 'center') { setFollow(false); centerOn(+el.dataset.lon, +el.dataset.lat); }
  else if (a === 'center-poly') { const w = sim.warningById.get(el.dataset.id); setFollow(false); const c = w.poly.reduce((m, p) => [m[0] + p[0] / w.poly.length, m[1] + p[1] / w.poly.length], [0, 0]); centerOn(c[0], c[1], 8.2); }
  else if (a === 'force-tor') { sim.addEvent({ kind: 'tornado', stormId: el.dataset.id }); render(true); }
  else if (a === 'warn-storm') { const s = sim.stormById.get(el.dataset.id); sim.addEvent({ kind: 'warning', type: 'TOR', tag: 'radar', stormId: s.id, durMin: 30, poly: null }); render(true); }
  else if (a === 'cancel') { sim.addEvent({ kind: 'cancel', warning: el.dataset.id }); render(true); }
  else if (a === 'survey') openSurvey(sim.tornadoById.get(el.dataset.id));
  else if (a === 'spawn') startTool({ kind: 'spawn', type: el.dataset.type, sev: el.dataset.sev !== '0' });
  else if (a === 'ref') { try { selectRef(JSON.parse(el.dataset.ref)); } catch { } }
  else if (a === 'wopen') { const id = el.dataset.id; openItem = openItem === id ? null : id; if (openItem) centerWatch(id); render(true); }
  else if (a === 'draw-warning') {
    const [type, tag] = $('mw-type').value.split('|');
    startTool({ kind: 'warning', pts: [], cfg: { type, tag, key: tag || type, durMin: Math.max(5, +$('mw-dur').value || 30), office: $('mw-office').value, desc: $('mw-desc').value.trim(), stormId: $('mw-storm').value } });
  }
}
