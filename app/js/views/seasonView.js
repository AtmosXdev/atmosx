// Season mode screens: the season hub (calendar, outlook map, day details), new-season form,
// playing / skipping / reviewing days, the end-of-day card and the season summary. All simulated.
import { app, loadScenario } from '../app/state.js';
import { MapView } from '../map/MapView.js';
import { GEO } from '../geo/geodata.js';
import { CAT_COLORS, CAT_SHORT, PROB_COLORS, PROB_LEVELS } from '../sim/outlook.js';
import { RISK_NAMES, RISK_TEXT } from '../sim/scenario.js';
import { newSeason, ensureDay, dayScenario, recordDay, seasonStats, seasonEnd, fmtDay, addDays, unpackOutlook, stateName, daysBetween } from '../sim/season.js';
import { seasonStore } from '../ui/storage.js';
import { esc } from '../util/core.js';

const $ = id => document.getElementById(id);
let mv = null, fitted = false, sel = 0, layer = 'categorical', showReports = true, ui = {}, formOpen = false, summaryOpen = false;
const olCache = new WeakMap();
const EF_COL = ['#9be08f', '#5fd3f0', '#f3e25a', '#ff9d2e', '#ff3b3b', '#ff4fff'];

export function initSeasonView(hooks) { ui = hooks; }
export const season = () => app.season;
export const inSeason = () => app.gameMode === 'season';
export const reviewing = () => inSeason() && app.seasonReview != null;
let warnedFull = false;
function save() { if (!app.season) return; seasonStore.save(app.season); if (!seasonStore.lastOk && !warnedFull) { warnedFull = true; ui.flash('Storage is full: delete an old saved season so this one keeps saving'); } }

// ---------- entering Season mode ----------
export function enterSeason() {
  app.gameMode = 'season';
  if (!app.season) { const last = seasonStore.list()[0]; if (last) app.season = seasonStore.get(last.id); }
  formOpen = !app.season; summaryOpen = false;
  if (app.season) { ensureDay(app.season, Math.min(app.season.cur, app.season.n - 1)); sel = Math.min(app.season.cur, app.season.n - 1); save(); }
  modeUi(); openHub();
}
export function openHub() { render(); ui.go('season'); }
export function modeUi() {
  const on = inSeason();
  $('tab-season').hidden = !on; $('btn-scen').hidden = on; $('ol-editbtn').hidden = on;
  const chip = $('season-chip'); chip.hidden = !on || !app.season;
  if (on && app.season) {
    const s = app.season, d = app.seasonReview ?? s.cur;
    chip.innerHTML = app.seasonReview != null ? `Reviewing <b>${fmtDay(s.days[d].date)}</b>` : s.finished ? `<b>Season over</b>` : `<b>${fmtDay(addDays(s.start, s.cur))}</b> · Day ${s.cur + 1}/${s.n}`;
  }
}

// ---------- playing days ----------
export function playToday({ stay = false } = {}) {
  const s = app.season; if (!s || s.finished) return;
  app.seasonReview = null;
  const sc = dayScenario(s, s.cur); save();
  loadScenario(sc);
  if (s.curT > 0) app.sim.runTo(s.curT);
  modeUi(); if (!stay || app.view === 'season') ui.go('radar'); hideDayEnd();
}
// storms still going at midnight are handed to the next day so the weather doesn't vanish
function carryOver(sim) {
  return sim.storms.filter(st => st.alive && st.type !== 'stratiform' && st.intensity > 0.25 && st.life - (sim.t - st.born) > 1800).slice(0, 40)
    .map(st => [+st.lon.toFixed(3), +st.lat.toFixed(3), st.type === 'line' ? 'multicell' : st.type, Math.round(st.life), Math.round(st.dir), Math.round(st.spd), +st.maxI.toFixed(2), st.sev ? 1 : 0, +(st.tp || 0).toFixed(2), Math.round(sim.t - st.born)]);
}
// the day ran out while playing: start the next day straight away and keep playing
export function autoNextDay() {
  const s = app.season; if (!inSeason() || !s || s.finished || app.seasonReview != null || !app.sim?.scenario?.season) return false;
  finishDay({ toHub: false });
  if (s.finished) { openHub(); return true; }
  playToday({ stay: true }); ui.setPlaying(true);
  ui.flash(`New day · ${fmtDay(s.days[s.cur].date, true)} · simulated`);
  return true;
}
// finish the current day (simulating whatever is left) and move on to the next one
export function finishDay({ toHub = true } = {}) {
  const s = app.season; if (!s || s.finished) return;
  const playing = app.sim?.scenario?.season?.id === s.id && app.sim.scenario.season.day === s.cur && app.seasonReview == null;
  if (!playing) loadScenario(dayScenario(s, s.cur));
  app.sim.runTo(app.sim.endT);
  recordDay(s, s.cur, app.sim);
  const carry = carryOver(app.sim);
  s.cur++; s.curT = 0;
  if (s.cur >= s.n) { s.finished = true; s.cur = s.n; }
  else { const nd = ensureDay(s, s.cur); if (!nd.played) nd.carry = carry.length ? carry : null; }
  sel = Math.min(s.cur, s.n - 1);
  save(); ui.setPlaying(false); hideDayEnd(); modeUi();
  if (s.finished) summaryOpen = true;
  if (toHub) openHub();
}
export function skipDay(opts) {
  const fromRadar = opts?.fromRadar;
  ui.flash('Simulating the rest of the day…');
  setTimeout(() => {
    if (!fromRadar) { finishDay(); return; }
    const was = app.playing; finishDay({ toHub: false });
    if (app.season.finished) { openHub(); return; }
    playToday({ stay: true }); if (was) ui.setPlaying(true);
  }, 30);
}
// skip forward through days until one has at least a Slight risk (or the season ends)
function skipQuiet() {
  const s = app.season; if (!s) return;
  ui.flash('Skipping quiet days…');
  setTimeout(() => {
    let k = 0;
    do { finishDay({ toHub: false }); k++; } while (!s.finished && ensureDay(s, s.cur).risk < 2 && k < 30);
    openHub();
  }, 30);
}
export function reviewDay(i) {
  const s = app.season; const day = s.days[i]; if (!day?.res) return;
  ui.flash('Loading ' + fmtDay(day.date) + '…');
  setTimeout(() => {
    app.seasonReview = i;
    loadScenario(dayScenario(s, i)); app.sim.runTo(app.sim.endT);
    modeUi(); ui.go('history');
  }, 30);
}
// keep the current day's time so a season can be resumed mid-day
export function saveProgress() {
  const s = app.season; if (!inSeason() || !s || app.seasonReview != null || !app.sim?.scenario?.season) return;
  if (app.sim.scenario.season.day !== s.cur) return;
  s.curT = Math.floor(app.sim.t / 60) * 60; save();
}

// ---------- end-of-day card on the radar ----------
export function checkDayEnd() {
  if (!inSeason() || app.seasonReview != null || !app.sim?.done || !app.sim.scenario.season) return;
  const el = $('dayend'); if (!el.hidden) return;
  const sim = app.sim; const tors = sim.tornadoes.length;
  el.innerHTML = `<small>Day complete · simulated</small><h2>${esc(fmtDay(sim.scenario.date, true))}</h2>
    <p>${tors} tornado${tors === 1 ? '' : 'es'} · ${sim.warnings.filter(w => w.type === 'TOR').length} tornado warnings · ${sim.warnings.filter(w => w.type === 'SVR').length} severe thunderstorm warnings</p>
    <div class="btnrow"><button class="btn pri" id="de-next">Next day ▶</button><button class="btn" id="de-hub">Season overview</button></div>`;
  el.hidden = false;
  $('de-next').onclick = () => finishDay();
  $('de-hub').onclick = () => { finishDay(); };
}
export function hideDayEnd() { const el = $('dayend'); if (el) el.hidden = true; }

// ---------- hub ----------
function render() {
  const root = $('season-root'); const s = app.season;
  if (!s || formOpen) { root.innerHTML = formHtml(); wireForm(); return; }
  const st = seasonStats(s); const today = s.finished ? null : s.days[s.cur];
  root.innerHTML = `
    <div class="olhead">
      <div><small>Season mode · simulated weather</small><h1>${esc(s.name)}</h1>
        <p>${fmtDay(s.start, true)} – ${fmtDay(seasonEnd(s), true)} · ${s.finished ? 'Season complete' : `Day ${s.cur + 1} of ${s.n} · today is <b>${fmtDay(today.date, true)}</b>`}</p></div>
      <div class="r btnrow">
        ${s.finished ? '' : `<button class="btn pri" id="sh-play">▶ Play ${fmtDay(today.date)}</button><button class="btn" id="sh-skip">⏭ Skip day</button><button class="btn" id="sh-quiet" title="Skip ahead to the next day with at least a Slight risk">⏩ Next active day</button>`}
        <button class="btn" id="sh-sum">Season summary</button><button class="btn" id="sh-new">Seasons…</button>
      </div>
    </div>
    <div class="sbody">
      <div class="panel scal" id="sh-cal">${calendarHtml(s)}</div>
      <div class="panel smap">
        <div class="oltabs" id="sh-tabs">${[['categorical', 'Outlook'], ['tornado', 'Tornado'], ['wind', 'Wind'], ['hail', 'Hail']].map(([k, t]) => `<button data-l="${k}" class="${layer === k ? 'on' : ''}">${t}</button>`).join('')}
          <label class="shrep"><input type="checkbox" id="sh-rep" ${showReports ? 'checked' : ''}> Reports</label></div>
        <div class="mapwrap"><canvas id="season-canvas"></canvas><div class="ollegend" id="sh-legend"></div><div class="credit">Simulated · not a real outlook</div></div>
      </div>
      <div class="panel sside" id="sh-side">${sideHtml(s, sel)}</div>
    </div>
    <div class="sstats">${chip('Tornadoes', st.tor)}${chip('Tornado warnings', st.torW)}${chip('PDS', st.pds)}${chip('Emergencies', st.tore)}${chip('Severe T-storm warnings', st.svr)}${chip('Reports', st.reports)}${chip('Moderate days', st.mdtDays)}${chip('High days', st.highDays)}</div>
    ${summaryOpen ? summaryHtml(s, st) : ''}`;
  wireHub();
  mv = new MapView($('season-canvas'), { style: 'outlook', minZoom: 3 }); fitted = false;
  legend();
}
const chip = (k, v) => `<div class="schip"><b>${v}</b><span>${k}</span></div>`;

function calendarHtml(s) {
  const months = []; let d = 0;
  while (d < s.n) {
    const iso = addDays(s.start, d), y = +iso.slice(0, 4), m = +iso.slice(5, 7);
    const first = new Date(Date.UTC(y, m - 1, 1)), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = []; for (let k = 0; k < first.getUTCDay(); k++) cells.push('<i></i>');
    for (let dd = 1; dd <= days; dd++) {
      const di = daysBetween(s.start, `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`);
      if (di < 0 || di >= s.n) { cells.push(`<i class="out">${dd}</i>`); continue; }
      const day = s.days[di]; const isToday = di === s.cur && !s.finished;
      if (!day) { cells.push(`<i class="fut">${dd}</i>`); continue; }
      const col = day.risk ? CAT_COLORS[day.risk] : 'transparent';
      cells.push(`<button data-d="${di}" class="${isToday ? 'today' : ''} ${di === sel ? 'sel' : ''} ${day.risk >= 2 ? 'dk' : ''}" style="background:${col}" title="${fmtDay(day.date)} · ${RISK_NAMES[day.risk]}">${dd}${day.res?.tor ? `<em>${day.res.tor}</em>` : ''}</button>`);
    }
    months.push(`<div class="cm"><h4>${first.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })} ${y}</h4><div class="cg"><b>S</b><b>M</b><b>T</b><b>W</b><b>T</b><b>F</b><b>S</b>${cells.join('')}</div></div>`);
    d = daysBetween(s.start, `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`);
  }
  return `<div class="calhead">Colors show each day's highest risk · numbers are tornadoes</div>${months.join('')}`;
}

function sideHtml(s, i) {
  const day = s.days[i]; if (!day) return '';
  const o = unpackOutlook(day.ol); const r = day.res; const isToday = i === s.cur && !s.finished;
  const kv = (k, v) => `<span>${k}</span><b>${v}</b>`;
  return `<small class="lbl">${isToday ? 'Today' : 'Day ' + (i + 1)} · simulated</small><h2>${fmtDay(day.date, true)}</h2>
    <div class="riskbadge" style="background:${day.risk ? CAT_COLORS[day.risk] : '#556'}">${day.risk ? RISK_NAMES[day.risk] + ' risk' : 'No severe risk'}${day.area ? ' · ' + esc(day.area) : ''}</div>
    <p class="pnote">${esc(day.note)}</p>
    ${r ? `<h3>What happened</h3><div class="kv">${kv('Tornadoes', `${r.tor}${r.tor ? ` (${r.ef.map((n, k) => n ? `EF${k}×${n}` : '').filter(Boolean).join(', ')})` : ''}`)}${kv('Strongest', r.maxEf >= 0 ? 'EF' + r.maxEf : '—')}
      ${kv('Tornado warnings', r.torW)}${kv('PDS · Emergencies', `${r.pds} · ${r.tore}`)}${kv('Severe T-storm warnings', r.svr)}${kv('Hail · wind reports', `${r.hail} · ${r.wind}`)}${kv('Watches · discussions', `${r.watches} · ${r.mds}`)}
      ${kv('Most reports', Object.entries(r.states || {}).sort((a, b) => b[1] - a[1]).slice(0, 2).map(e => stateName(e[0])).join(', ') || '—')}</div>
      <div class="btnrow"><button class="btn" id="sd-review">Review this day</button></div>` :
      isToday ? `<div class="btnrow"><button class="btn pri" id="sd-play">▶ Play this day</button><button class="btn" id="sd-skip">⏭ Skip day</button></div>` : ''}
    <h3>Outlook discussion</h3><div class="disc">${esc(o.discussion || '')}</div>`;
}

function formHtml() {
  const list = seasonStore.list(); const y = new Date().getFullYear() + 1;
  return `<div class="sform">
    <div class="olhead"><div><small>Season mode · simulated weather</small><h1>${app.season ? 'Seasons' : 'Start a new season'}</h1><p>Live through a fictional severe weather season day by day. The dates follow the real calendar.</p></div>
      <div class="r btnrow">${app.season ? '<button class="btn" id="sf-back">Back to current season</button>' : ''}</div></div>
    <div class="sfgrid">
      <div class="panel sfbox"><h3>New season</h3>
        <label class="field">Name<input id="sf-name" value="Season ${y}"></label>
        <div class="grid2"><label class="field">Starts on<input id="sf-start" type="date" value="${y}-04-01"></label>
        <label class="field">Length<select id="sf-n">${[[30, '30 days'], [45, '45 days'], [61, 'About 2 months'], [92, 'About 3 months'], [122, 'About 4 months'], [183, 'About 6 months'], [365, 'One year from the start date'], ['year', 'Whole calendar year (Jan 1 – Dec 31)']].map(([v, t]) => `<option value="${v}" ${v === 61 ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <details class="more"><summary>Advanced</summary><label class="field">Seed (same seed = same season)<input id="sf-seed" placeholder="random"></label></details>
        <p class="note" id="sf-end"></p>
        <div class="btnrow"><button class="btn pri" id="sf-create">Create season</button></div>
        <p class="note">Spring seasons are the most active. Storm areas drift north through late spring and summer, and summer brings more wind and hail days.</p>
      </div>
      <div class="panel sfbox"><h3>Saved seasons</h3>${list.length ? list.map(x => `<div class="saved"><b>${esc(x.name)}</b><small>${fmtDay(x.start, true)} · ${x.finished ? 'complete' : `day ${Math.min(x.cur + 1, x.n)} of ${x.n}`}</small><div class="btnrow"><button class="btn pri" data-open="${x.id}">${app.season?.id === x.id ? 'Current' : 'Open'}</button><button class="btn" data-del="${x.id}">Delete</button></div></div>`).join('') : '<div class="empty">No seasons yet.</div>'}</div>
    </div></div>`;
}
function wireForm() {
  // "Whole calendar year" moves the start to Jan 1 of the chosen year
  const span = () => { let st = $('sf-start').value, n = +$('sf-n').value; if ($('sf-n').value === 'year' && st) { st = st.slice(0, 4) + '-01-01'; n = daysBetween(st, (+st.slice(0, 4) + 1) + '-01-01'); } return { st, n }; };
  const endNote = () => { if ($('sf-n').value === 'year' && $('sf-start').value) $('sf-start').value = $('sf-start').value.slice(0, 4) + '-01-01'; const { st, n } = span(); if (st) $('sf-end').textContent = `Runs ${fmtDay(st, true)} to ${fmtDay(addDays(st, n - 1), true)} · ${n} days.${n > 200 ? ' Winter brings fast, cold-season storm systems in the South, spring is the busiest, summer brings derechos in the north, and fall has a second, smaller peak.' : ''}`; };
  $('sf-start').oninput = endNote; $('sf-n').onchange = endNote; endNote();
  $('sf-create').onclick = () => {
    const { st: start, n } = span(); if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '')) { $('sf-end').textContent = 'Pick a start date.'; return; }
    ui.flash('Creating season…');
    setTimeout(() => {
      const s = newSeason({ name: $('sf-name').value.trim() || 'Season', start, n, seed: $('sf-seed').value.trim() });
      ensureDay(s, 0); app.season = s; app.seasonReview = null; sel = 0; formOpen = false; summaryOpen = false; save(); modeUi(); render();
    }, 30);
  };
  if ($('sf-back')) $('sf-back').onclick = () => { formOpen = false; render(); };
  document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { app.season = seasonStore.get(b.dataset.open); app.seasonReview = null; formOpen = false; sel = Math.min(app.season.cur, app.season.n - 1); ensureDay(app.season, sel); modeUi(); render(); });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
    if (!confirmDel(b)) return;
    seasonStore.remove(b.dataset.del); if (app.season?.id === b.dataset.del) app.season = null; render();
  });
}
// two-click delete (no browser dialogs)
function confirmDel(b) { if (b.dataset.armed) return true; b.dataset.armed = 1; b.textContent = 'Click again to delete'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; } }, 3000); return false; }

function wireHub() {
  const on = (id, fn) => { const e = $(id); if (e) e.onclick = fn; };
  on('sh-play', playToday); on('sh-skip', skipDay); on('sh-quiet', skipQuiet);
  on('sh-sum', () => { summaryOpen = true; render(); }); on('sh-new', () => { formOpen = true; render(); });
  on('sd-play', playToday); on('sd-skip', skipDay); on('sd-review', () => reviewDay(sel));
  on('sum-close', () => { summaryOpen = false; render(); });
  document.querySelectorAll('#sh-cal [data-d]').forEach(b => b.onclick = () => { sel = +b.dataset.d; document.querySelectorAll('#sh-cal [data-d]').forEach(x => x.classList.toggle('sel', x === b)); $('sh-side').innerHTML = sideHtml(app.season, sel); wireHub2(); });
  document.querySelectorAll('#sh-tabs [data-l]').forEach(b => b.onclick = () => { layer = b.dataset.l; document.querySelectorAll('#sh-tabs [data-l]').forEach(x => x.classList.toggle('on', x === b)); legend(); });
  $('sh-rep').onchange = e => { showReports = e.target.checked; legend(); };
}
function wireHub2() { const on = (id, fn) => { const e = $(id); if (e) e.onclick = fn; }; on('sd-play', playToday); on('sd-skip', skipDay); on('sd-review', () => reviewDay(sel)); }

function legend() {
  const el = $('sh-legend'); if (!el) return;
  const items = layer === 'categorical' ? [0, 1, 2, 3, 4, 5].map(l => [CAT_COLORS[l], CAT_SHORT[l]]) : PROB_LEVELS[layer].filter(p => p <= 30).map(p => [PROB_COLORS[layer][p], p + '%']);
  el.innerHTML = items.map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join('') + (showReports ? `<span><i style="background:#ff3b3b;height:4px"></i>Tornado</span><span><i style="background:#3d7dff;border-radius:50%;width:10px;height:10px"></i>Wind</span><span><i style="background:#2fcf5a;border-radius:50%;width:10px;height:10px"></i>Hail</span>` : '');
}

function summaryHtml(s, st) {
  const efs = st.ef.map((n, i) => `<span class="ef" style="background:${EF_COL[i]}">EF${i} ${n}</span>`).join('');
  const row = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
  return `<div class="ssum"><div class="ssbox card">
    <small>${s.finished ? 'Season complete' : 'Season so far'} · simulated</small><h1>${esc(s.name)}</h1>
    <p>${fmtDay(s.start, true)} – ${fmtDay(seasonEnd(s), true)} · ${st.days} day${st.days === 1 ? '' : 's'} played</p>
    <div class="sgrid">${row('Tornadoes', st.tor)}${row('Tornado warnings', st.torW)}${row('PDS tornado warnings', st.pds)}${row('Tornado emergencies', st.tore)}
      ${row('Severe thunderstorm warnings', st.svr)}${row('Severe weather reports', st.reports)}${row('Moderate risk days', st.mdtDays)}${row('High risk days', st.highDays)}
      ${row('Most active day', st.best ? `${fmtDay(st.best.date, true)} · ${st.best.tor} tornadoes, ${st.best.reports} reports` : '—')}
      ${row('Most active region', st.region ? `${st.region.name} · ${st.region.n} reports` : '—')}</div>
    <div class="efrow">${efs}</div>
    <p class="note">Also: ${st.watches} watches, ${st.mds} mesoscale discussions, ${st.hail} hail and ${st.wind} wind reports, ${st.ffw} flash flood warnings. ${st.topStates.length > 1 ? 'Busiest states: ' + st.topStates.map(([k, v]) => `${stateName(k)} (${v})`).join(', ') + '.' : ''}</p>
    <div class="btnrow"><button class="btn pri" id="sum-close">Close</button></div></div></div>`;
}

// ---------- map frame ----------
export function frameSeason() {
  if (!mv || !app.season || formOpen) return;
  if (!fitted) { if (mv.w < 50) mv.resize(); if (mv.w < 50) return; mv.fitBounds(-122, 25, -68, 49.5, 10); fitted = true; }
  const day = app.season.days[sel]; mv.drawBase(); if (!day) return;
  let o = olCache.get(day); if (!o) { o = unpackOutlook(day.ol); olCache.set(day, o); }
  const ctx = mv.ctx; ctx.save(); ctx.lineJoin = 'round';
  const fill = (ring, col) => { mv.pathLonLat(ctx, ring, true); ctx.fillStyle = col; ctx.globalAlpha = 0.92; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(30,30,30,.75)'; ctx.lineWidth = 1.4; ctx.stroke(); };
  if (layer === 'categorical') { (o.tstm || []).forEach(c => fill(c.ring, CAT_COLORS[0])); o.categorical.slice().sort((a, b) => a.level - b.level).forEach(c => fill(c.ring, CAT_COLORS[c.level])); }
  else (o[layer] || []).slice().sort((a, b) => a.p - b.p).forEach(c => fill(c.ring, PROB_COLORS[layer][c.p] || '#888'));
  ctx.strokeStyle = 'rgba(40,40,40,.5)'; ctx.lineWidth = 0.8; mv._strokeLines(ctx, GEO.states); mv._strokeLines(ctx, GEO.prov); ctx.lineWidth = 1.2; mv._strokeLines(ctx, GEO.intl);
  if (showReports && day.res) {
    for (const [type, lon, lat] of day.res.reps) { const [x, y] = mv.project(lon, lat); ctx.fillStyle = type === 2 ? '#2fcf5a' : '#3d7dff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, 3.6, 0, 7); ctx.fill(); ctx.stroke(); }
    for (const [ef, x0, y0, x1, y1] of day.res.tracks) {
      const [a, b] = mv.project(x0, y0), [c, d] = mv.project(x1, y1);
      ctx.strokeStyle = '#000'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke();
      ctx.strokeStyle = '#ff3b3b'; ctx.lineWidth = 2.6 + ef * 0.5; ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke();
      ctx.fillStyle = '#ff3b3b'; ctx.beginPath(); ctx.arc(a, b, 3.5, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
  mv.drawLabels(ctx, {});
}
