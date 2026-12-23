// Forecaster Career screens: accounts, dashboard, shift briefing, outlook issuing, end-of-shift report,
// multiplayer servers (browser version) with offices, text chat and mute. All weather is simulated.
import { app, loadScenario } from '../app/state.js';
import { MapView } from '../map/MapView.js';
import { GEO } from '../geo/geodata.js';
import { CAT_COLORS, CAT_SHORT, PROB_COLORS, outlookRisk, catAt } from '../sim/outlook.js';
import { RISK_NAMES, RISK_TEXT } from '../sim/scenario.js';
import { outline } from '../sim/watches.js';
import { esc, pointInPoly } from '../util/core.js';
import { setOutlookSource } from './outlookView.js';
import * as C from '../career/career.js';
import { OFFICE_CAP } from '../career/offices.js';
import * as M from '../career/models.js';
import * as K from '../career/coach.js';
import * as N from '../career/online.js';

const $ = id => document.getElementById(id);
const KEY = 'tempestx.career.v1';
const MUTE_KEY = 'tempestx.career.mute.v1';
let ui = {}, screen = 'loading', gmv = null, gFitted = false, gLayer = 'cape', gHour = 17, gPlay = 0, gHover = null, olGuide = 'off', chartsDrawn = false, msg = '', showHints = false;
const edgesCache = new Map();
const store = {
  read() { try { return JSON.parse(localStorage.getItem(KEY)) || { profiles: {}, accounts: {}, current: null }; } catch { return { profiles: {}, accounts: {}, current: null }; } },
  write(d) { try { localStorage.setItem(KEY, JSON.stringify(d)); return true; } catch { return false; } },
};
export const inCareer = () => app.gameMode === 'career';
const P = () => app.career?.profile;
const S = () => app.career?.shift;

export function initCareerView(hooks) { ui = hooks; }

// ---------- entering / leaving ----------
export async function enterCareer() {
  app.gameMode = 'career';
  app.career ||= { profile: null, shift: null, mp: null };
  screen = 'loading'; render(); ui.go('career'); careerModeUi();
  await N.initOnline();
  if (!P()) await pickStartScreen();
  else screen = S()?.phase === 'report' ? 'report' : 'dash';
  render();
}
const offlineChosen = () => { try { return localStorage.getItem('tempestx.career.offline') === '1'; } catch { return false; } };
const setOffline = on => { try { on ? localStorage.setItem('tempestx.career.offline', '1') : localStorage.removeItem('tempestx.career.offline'); } catch { } };
async function pickStartScreen() {
  if (N.isOnline() && !offlineChosen()) {                       // signed in (claude.ai, or a saved TempestX account)
    const p = await N.loadOnlineProfile() || store.read().profiles['online:' + N.online.uid];
    if (p) { app.career.profile = p; screen = 'dash'; } else screen = 'create';
    return;
  }
  if (N.accountMode() && !offlineChosen()) { screen = 'account'; return; }   // TempestX server: log in or sign up
  const d = store.read(); const p = d.current && d.profiles[d.current];  // this computer only (stays logged in until Log out)
  if (p) { app.career.profile = p; screen = 'dash'; } else screen = 'login';
}
export function leaveCareer() {
  saveCareer();
  if (app.career?.mp) leaveServer(true);
  app.hudRisk = null; app.radarExtra = null; app.careerBlockPlay = null; app.careerWarnCheck = null; app.onPlayerWarning = null; app.careerOutlookEdit = false; app.suggPoly = null; if (app.career) app.career.sugg = null; hideSugg(); endTutorial(false);
  setOutlookSource(null);
  app.gameMode = 'sandbox';
  careerModeUi();
}
export function careerModeUi() {
  const on = inCareer();
  $('tab-career').hidden = !on;
  if (on) { $('btn-scen').hidden = true; $('tab-season').hidden = true; $('ol-editbtn').hidden = true; }
  const chip = $('season-chip');
  if (on) {
    const s = S(); chip.hidden = !P();
    if (P()) chip.innerHTML = s ? `<b>${esc(s.office)}</b> · ${esc(C.fmtDay(s.date))}${s.server ? ' · ' + esc(serverName(s.server)) : ''}` : `${esc(P().avatar)} <b>${esc(C.RANKS[C.rankOf(P().xp)].name)}</b>`;
  }
  $('mpchat').hidden = !(on && app.career?.mp);
}
const serverName = id => N.SERVERS.find(s => s.id === id)?.name || id;

// ---------- saving ----------
let saveTimer = 0;
export function saveCareer() {
  const p = P(); if (!p) return;
  const s = S();
  if (s && app.sim?.scenario?.career && s.phase === 'live') s.simT = Math.floor(app.sim.t / 60) * 60, s.events = app.sim.scenario.events.filter(e => !e.remote);
  p.shift = s ? JSON.parse(JSON.stringify(s)) : null;
  const d = store.read(); d.profiles[p.id] = p; d.current = p.id; store.write(d);
  if (N.isOnline() && p.id.startsWith('online:')) { clearTimeout(saveTimer); saveTimer = setTimeout(() => N.saveOnlineProfile(p), 1500); }
}

// ---------- accounts ----------
async function hashPw(salt, pw) {
  const txt = salt + ':' + pw;
  try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
  catch { let h = 2166136261; for (let i = 0; i < txt.length; i++) { h ^= txt.charCodeAt(i); h = Math.imul(h, 16777619); } return 'f' + (h >>> 0).toString(16); }
}
async function createLocal(f) {
  const d = store.read(); const user = f.user.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,20}$/.test(user)) return 'Usernames are 3–20 letters, numbers, dots, dashes or underscores.';
  if (d.accounts[user]) return 'That username is taken on this computer. Log in instead.';
  if (f.pw.length < 4) return 'Use a password of at least 4 characters.';
  if (f.pw !== f.pw2) return "The passwords don't match.";
  const salt = Math.random().toString(36).slice(2, 12);
  const p = C.newProfile({ name: f.name.trim() || f.user, avatar: f.avatar, color: f.color, office: f.office, difficulty: f.difficulty });
  p.account = user;
  d.accounts[user] = { id: p.id, salt, hash: await hashPw(salt, f.pw) }; d.profiles[p.id] = p; d.current = p.id; store.write(d);
  app.career.profile = p; return null;
}
async function loginLocal(user, pw) {
  const d = store.read(); const a = d.accounts[user.trim().toLowerCase()];
  if (!a || await hashPw(a.salt, pw) !== a.hash) return 'Wrong username or password.';
  d.current = a.id; store.write(d); app.career.profile = d.profiles[a.id]; return null;
}
function createOnline(f) {
  const p = C.newProfile({ name: f.name.trim() || 'Forecaster', avatar: f.avatar, color: f.color, office: f.office, difficulty: f.difficulty });
  p.id = 'online:' + N.online.uid; p.account = null; app.career.profile = p; saveCareer();
  N.saveOnlineProfile(p);
}
async function logout() {
  saveCareer(); if (app.career.mp) leaveServer(true);
  const d = store.read(); d.current = null; store.write(d);
  const wasOnline = P()?.id.startsWith('online:');
  app.career.profile = null; app.career.shift = null;
  if (wasOnline && N.accountMode()) await N.signOut();
  if (N.online.mode === 'claude' && N.isOnline()) screen = 'create';
  else screen = N.accountMode() && !offlineChosen() ? 'account' : 'login';
  render(); careerModeUi();
}

// ---------- rendering ----------
function render() {
  const root = $('career-root'); if (!root) return;
  chartsDrawn = false; gmv = null; reportViews = null;
  const html = {
    loading: () => `<div class="cempty"><div class="spin"></div><p>Opening your forecaster career…</p></div>`,
    login: loginHtml, account: accountHtml, create: createHtml, dash: dashHtml, brief: briefHtml, report: reportHtml, servers: serversHtml, lobby: lobbyHtml,
  }[screen] || dashHtml;
  root.innerHTML = html();
  wire();
  careerModeUi();
}
export function refreshCareer() { if (inCareer() && app.view === 'career') render(); }

const avatarPicker = (sel, col) => `<div class="avpick">${C.AVATARS.map(a => `<button type="button" class="av${a === sel ? ' on' : ''}" data-av="${a}">${a}</button>`).join('')}</div>
  <div class="colpick">${C.AVATAR_COLORS.map(c => `<button type="button" class="${c === col ? 'on' : ''}" data-col="${c}" style="background:${c}"></button>`).join('')}</div>`;
const officeOptions = sel => C.OFFICES.map(o => `<option value="${o.id}" ${o.id === sel ? 'selected' : ''}>${o.id} · ${esc(o.name)} (${esc(o.city)})</option>`).join('');

function loginHtml() {
  const d = store.read(); const names = Object.keys(d.accounts);
  return `<div class="cwrap narrow"><div class="chead"><small>Forecaster Career · simulated weather</small><h1>Sign in</h1><p>Your career is saved on this computer. In the browser version on claude.ai you're signed in automatically.</p></div>
    <div class="cgrid2">
      <form class="panel cbox" id="cf-login"><h3>Log in</h3>
        <label class="field">Username<input id="li-user" autocomplete="username" list="li-users"><datalist id="li-users">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist></label>
        <label class="field">Password<input id="li-pw" type="password" autocomplete="current-password"></label>
        <p class="note bad" id="li-msg">${esc(msg)}</p>
        <div class="btnrow"><button class="btn pri" type="submit">Log in</button></div></form>
      <form class="panel cbox" id="cf-new"><h3>Create an account</h3>
        <div class="grid2"><label class="field">Username<input id="na-user" autocomplete="username"></label><label class="field">Forecaster name<input id="na-name" placeholder="shown on the leaderboard"></label></div>
        <div class="grid2"><label class="field">Password<input id="na-pw" type="password" autocomplete="new-password"></label><label class="field">Repeat password<input id="na-pw2" type="password" autocomplete="new-password"></label></div>
        <label class="field">Home office<select id="na-office">${officeOptions('SPF')}</select></label>
        <label class="field">Difficulty<select id="na-diff">${Object.entries(K.DIFFICULTY).map(([k, d]) => `<option value="${k}">${d.name}: ${esc(d.desc)}</option>`).join('')}</select></label>
        <div class="field">Avatar${avatarPicker(C.AVATARS[0], C.AVATAR_COLORS[0])}</div>
        <p class="note bad" id="na-msg"></p>
        <div class="btnrow"><button class="btn pri" type="submit">Create account</button></div>
        <p class="note">Passwords are stored scrambled (hashed) on this computer only.</p></form>
    </div>${N.accountMode() ? `<p class="note" style="margin-top:12px"><a href="#" id="cl-online">Log in to the TempestX server instead (needed for multiplayer)</a></p>` : `<p class="note" style="margin-top:12px">Multiplayer needs a TempestX server. <a href="#" id="ca-server">Server settings</a></p>${serverSettingsHtml(true)}`}</div>`;
}
function accountHtml() {
  const last = N.remembered();
  return `<div class="cwrap narrow"><div class="chead"><small>Forecaster Career · TempestX server</small><h1>Log in</h1><p>Your account lives on the TempestX server, so you can log in from any computer and play multiplayer. You stay logged in until you press Log out.</p></div>
    <div class="cgrid2">
      <form class="panel cbox" id="ca-login"><h3>Log in</h3>
        <label class="field">Username<input id="ai-user" autocomplete="username" value="${esc(last)}"></label>
        <label class="field">Password<input id="ai-pw" type="password" autocomplete="current-password"></label>
        <p class="note bad" id="ai-msg">${esc(msg)}</p>
        <div class="btnrow"><button class="btn pri" type="submit">Log in</button></div></form>
      <form class="panel cbox" id="ca-new"><h3>Create an account</h3>
        <div class="grid2"><label class="field">Username<input id="an-user" autocomplete="username"></label><label class="field">Forecaster name<input id="na-name" maxlength="32" placeholder="shown to other players"></label></div>
        <div class="grid2"><label class="field">Password<input id="an-pw" type="password" autocomplete="new-password"></label><label class="field">Repeat password<input id="an-pw2" type="password" autocomplete="new-password"></label></div>
        <label class="field">Home office<select id="na-office">${officeOptions('SPF')}</select></label>
        <label class="field">Difficulty<select id="na-diff">${Object.entries(K.DIFFICULTY).map(([k, d]) => `<option value="${k}">${d.name}: ${esc(d.desc)}</option>`).join('')}</select></label>
        <div class="field">Avatar${avatarPicker(C.AVATARS[0], C.AVATAR_COLORS[0])}</div>
        <p class="note bad" id="an-msg"></p>
        <div class="btnrow"><button class="btn pri" type="submit">Create account</button></div>
        <p class="note">Passwords are checked by the server and never stored in the game.</p></form>
    </div>
    <p class="note" style="margin-top:12px"><a href="#" id="ca-offline">Play offline on this computer instead</a> · <a href="#" id="ca-server">Server settings</a></p>${serverSettingsHtml(true)}</div>`;
}
function serverSettingsHtml(hidden) {
  const c = N.serverConfig();
  return `<form class="panel cbox" id="ss-form" ${hidden ? 'hidden' : ''} style="margin-top:12px"><h3>Multiplayer server</h3>
    <p class="note">${c ? (c.custom ? 'Using a server you entered.' : 'Using the built-in TempestX server.') : 'No server is set up in this copy yet.'} To use a different one, paste its Project URL and anon key.</p>
    <div class="grid2"><label class="field">Server URL<input id="ss-url" placeholder="https://xxxx.supabase.co" value="${esc(c?.custom ? c.url : '')}"></label><label class="field">Anon key<input id="ss-key" placeholder="eyJ…" value="${esc(c?.custom ? c.key : '')}"></label></div>
    <div class="btnrow"><button class="btn pri" type="submit">Save and connect</button><button class="btn" type="button" id="ss-reset">Use built-in server</button></div></form>`;
}
function createHtml() {
  return `<div class="cwrap narrow"><div class="chead"><small>Forecaster Career · simulated weather</small><h1>Create your forecaster</h1><p>${N.accountMode() ? `You're logged in as <b>${esc(N.online.username || '')}</b>. Your career saves to your account, so you can log in from any computer.` : "You're signed in through claude.ai, so your career saves to your account and you can log back in from anywhere."}</p></div>
    <form class="panel cbox" id="cf-online">
      <label class="field">Forecaster name<input id="na-name" maxlength="32" placeholder="shown to other players and on the leaderboard"></label>
      <label class="field">Home office<select id="na-office">${officeOptions('SPF')}</select></label>
      <label class="field">Difficulty<select id="na-diff">${Object.entries(K.DIFFICULTY).map(([k, d]) => `<option value="${k}">${d.name}: ${esc(d.desc)}</option>`).join('')}</select></label>
      <div class="field">Avatar${avatarPicker(C.AVATARS[0], C.AVATAR_COLORS[0])}</div>
      <p class="note bad" id="na-msg"></p>
      <div class="btnrow"><button class="btn pri" type="submit">Start my career</button></div></form></div>`;
}

const tile = (k, v, sub = '') => `<div class="ctile"><span>${k}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
function dashHtml() {
  const p = P(); if (!p) return loginHtml();
  const rp = C.rankProgress(p.xp), acc = C.accuracyOf(p), off = C.officeById(p.office), st = p.stats;
  const best = p.history.filter(h => h.acc != null).sort((a, b) => b.acc - a.acc)[0];
  const ach = C.ACHIEVEMENTS.map(a => ({ ...a, at: p.achievements[a.id] }));
  const recent = ach.filter(a => a.at).sort((a, b) => b.at.localeCompare(a.at));
  const s = S();
  return `<div class="cwrap">
    <div class="chead row"><div class="cid"><div class="cav" style="background:${esc(p.color)}">${esc(p.avatar)}</div>
      <div><small>Forecaster Career · simulated weather</small><h1>${esc(p.name)}</h1><p>${esc(C.RANKS[rp.i].name)} · ${esc(off.name)} (${off.id})${p.id.startsWith('online:') ? (N.accountMode() ? ' · online account ' + esc(N.online.username || '') : ' · signed in with claude.ai') : p.account ? ' · ' + esc(p.account) + ' (this computer)' : ''}</p></div></div>
      <div class="btnrow r">${s && s.phase !== 'report' ? `<button class="btn pri" id="cd-resume">▶ Resume shift (${esc(C.fmtDay(s.date))})</button>` : `<button class="btn pri" id="cd-start">▶ Start a shift</button>`}
        <button class="btn" id="cd-servers" ${N.isOnline() && P().id.startsWith('online:') ? '' : 'disabled title="Log in to the TempestX server (Log out, then log in online) to play multiplayer"'}>👥 Multiplayer</button>
        <label class="btn sel">Office <select id="cd-office">${officeOptions(p.office)}</select></label>
        <label class="btn sel">Difficulty <select id="cd-diff">${Object.entries(K.DIFFICULTY).map(([k, d]) => `<option value="${k}" ${K.diffOf(p) === k ? 'selected' : ''}>${d.name}</option>`).join('')}</select></label>
        <button class="btn" id="cd-logout">${p.account ? 'Log out' : 'Switch forecaster'}</button></div></div>
    <div class="xpbar"><div><b>${esc(C.RANKS[rp.i].name)}</b><span>${p.xp.toLocaleString()} XP${rp.next ? ` · ${rp.need.toLocaleString()} XP to ${esc(rp.next)}` : ' · top rank'}</span></div><i><em style="width:${(rp.frac * 100).toFixed(1)}%"></em></i>
      <div class="ranks">${C.RANKS.map((r, i) => `<span class="${i <= rp.i ? 'on' : ''}" title="${esc(r.name)} · ${r.xp.toLocaleString()} XP">${i + 1}</span>`).join('')}</div></div>
    <p class="note" id="cd-msg">${esc(msg)}</p>
    ${!p.history.length && !Object.keys(p.tutorials || {}).length ? `<div class="welcome panel"><span>👋 <b>New to forecasting?</b> Try a 1-minute lesson first, or just press <b>Start a shift</b>. On ${esc(K.DIFFICULTY[K.diffOf(p)].name)}, the game helps you every step of the way.</span><span class="btnrow"><button class="btn" data-tut="risks">🎓 How risk categories work</button><button class="btn" data-tut="radar">🎓 Reading radar</button></span></div>` : ''}
    <div class="ctiles">${tile('Forecast accuracy', acc == null ? '—' : acc + '%', st.accN ? `${st.accN} graded outlooks` : 'no outlooks yet')}${tile('Shifts worked', st.shifts)}${tile('Outlooks issued', st.outlooks)}${tile('Warnings issued', st.warnings)}
      ${tile('Tornado warnings', st.tor)}${tile('PDS warnings', st.pds)}${tile('Tornado emergencies', st.tore)}${tile('Seasons completed', st.seasons, `season ${p.season.year}`)}</div>
    <div class="cgrid3">
      <div class="panel cchart"><h3>Career progression (XP)</h3><canvas id="ch-xp"></canvas></div>
      <div class="panel cchart"><h3>Forecast accuracy over time</h3><canvas id="ch-acc"></canvas></div>
      <div class="panel cbest"><h3>Best forecast</h3>${best ? `<b class="big">${best.acc}%</b><p>${esc(C.fmtDay(best.date, true))} · ${best.office} · ${best.risk ? RISK_NAMES[best.risk] + ' risk day' : 'quiet day'} · ${best.tor} tornado${best.tor === 1 ? '' : 'es'}</p>` : '<p class="dim">Issue an outlook on a shift to get your first grade.</p>'}
        <h3>Recent achievements</h3>${recent.length ? recent.slice(0, 4).map(a => `<div class="achrow"><b>🏅 ${esc(a.name)}</b><small>${esc(a.desc)}</small></div>`).join('') : '<p class="dim">None yet.</p>'}</div>
    </div>
    <div class="cgrid2b">
      <div class="panel learn"><h3>Learn to forecast</h3><p class="dim">Short, skippable lessons. ${esc(K.DIFFICULTY[K.diffOf(p)].desc)}</p>
        <div class="tutgrid">${K.TUTORIALS.map(t => `<button class="tutbtn${p.tutorials?.[t.id] ? ' done' : ''}" data-tut="${t.id}"><b>${p.tutorials?.[t.id] ? '✅' : '🎓'} ${esc(t.name)}</b><small>about ${t.mins} min</small></button>`).join('')}</div>
        ${K.diffOf(p) !== 'advanced' ? `<label class="field chk"><input type="checkbox" id="cd-sugg" ${p.noSuggest ? '' : 'checked'}> Warning suggestions during shifts</label>` : ''}</div>
      <div class="panel">${dutiesHtml(p)}</div>
    </div>
    <div class="cgrid2b">
      <div class="panel"><h3>Forecast history</h3>${p.history.length ? `<div class="tscroll"><table class="ctable"><thead><tr><th>Date</th><th>Office</th><th>Day</th><th>Your max</th><th>Outlook</th><th>Warnings</th><th>Discussion</th><th>Tornadoes</th><th>XP</th></tr></thead><tbody>
        ${p.history.slice(0, 60).map(h => h.season ? `<tr class="season"><td>${esc(h.date.slice(0, 4))}</td><td colspan="7">Season completed</td><td>+${h.xp}</td></tr>` : `<tr><td>${esc(C.fmtDay(h.date))}${h.mp ? ' 👥' : ''}</td><td>${h.office}</td><td><i class="rk" style="background:${h.risk ? CAT_COLORS[h.risk] : '#556'}"></i>${CAT_SHORT[h.risk] || 'None'}</td><td>${h.myRisk ? CAT_SHORT[h.myRisk] : '—'}</td><td>${h.acc == null ? '—' : h.acc + '%'}</td><td>${h.warn}%</td><td>${h.disc}%</td><td>${h.tor}${h.maxEf >= 0 ? ` (EF${h.maxEf})` : ''}</td><td>+${h.xp}</td></tr>`).join('')}</tbody></table></div>` : '<p class="dim">Your shifts will show up here.</p>'}</div>
      <div class="panel"><h3>Achievements · ${recent.length}/${ach.length}</h3><div class="achgrid">${ach.map(a => `<div class="ach${a.at ? ' got' : ''}" title="${esc(a.desc)}"><b>${a.at ? '🏅' : '🔒'} ${esc(a.name)}</b><small>${esc(a.desc)}</small></div>`).join('')}</div></div>
    </div></div>`;
}

function briefHtml() {
  const s = S(); const sc = app.sim.scenario; const p = P(); const diff = K.diffOf(p);
  const lines = C.briefingText(app.sim.outlook, sc, s.office);
  const prods = M.PRODUCT_SETS[diff]; if (!prods.includes(gLayer)) gLayer = prods[1];
  const m = model(); const adv = advice();
  if (gHour < M.HOURS[0] || gHour > M.HOURS.at(-1)) gHour = m.startH + 5;
  return `<div class="cwrap wide"><div class="chead row"><div><small>Shift briefing · simulated weather · ${esc(K.DIFFICULTY[diff].name)}</small><h1>${esc(C.officeById(s.office).name)}</h1><p>${esc(C.fmtDay(s.date, true))}${s.server ? ' · ' + esc(serverName(s.server)) : ''} · you can warn only inside your office's counties</p></div>
      <div class="btnrow r">${diff === 'beginner' ? '<button class="btn pri" id="cb-rec">✨ Use recommended outlook</button>' : ''}<button class="btn ${diff === 'beginner' ? '' : 'pri'}" id="cb-ol">✏️ Draw my outlook</button><button class="btn" id="cb-dash">Dashboard</button></div></div>
    <div class="cbrief">
      <div class="panel cbtext"><h3>Forecast briefing</h3>${lines.map(l => `<p>${K.withTerms(esc(l))}</p>`).join('')}
        ${diff !== 'advanced' ? assistantHtml(adv, diff) : ''}
        <h3>Your shift</h3><ol class="steps"><li><b>Outlook:</b> ${diff === 'beginner' ? 'press <b>Use recommended outlook</b> (or draw your own), check it, then <b>Issue outlook</b>.' : 'draw your risk areas on the Outlook tab, write a discussion, then <b>Issue outlook</b>.'}</li>
        <li><b>Warnings:</b> watch the radar and warn storms in your counties from the Storms panel.${diff !== 'advanced' ? ' Suggestions pop up when a storm turns dangerous.' : ''}</li><li>When the day ends you get your <b>shift report</b> and XP.</li></ol>
        ${dutiesHtml(p)}</div>
      <div class="panel cbmap"><div class="oltabs" id="cb-tabs">${prods.map(k => `<button data-g="${k}" class="${gLayer === k ? 'on' : ''}" title="${esc(M.PRODUCTS[k].name + ': ' + M.PRODUCTS[k].simple)}">${esc(M.PRODUCTS[k].short)}</button>`).join('')}</div>
        <div class="mapwrap"><canvas id="cb-canvas"></canvas><div class="ollegend" id="cb-legend"></div><div class="mread" id="cb-read"></div><div class="credit">Simulated model guidance · not real data</div></div>
        <div class="hourbar"><button class="tb" id="cb-play">${gPlay ? '❚❚' : '▶'}</button><input type="range" id="cb-hour" min="${M.HOURS[0]}" max="${M.HOURS.at(-1)}" step="1" value="${gHour}"><b id="cb-hl">${M.hourLabel(gHour)}</b><small id="cb-desc">${esc(M.PRODUCTS[gLayer].simple)}</small></div></div>
    </div></div>`;
}
function assistantHtml(adv, diff) {
  if (!adv) return '';
  const showAll = diff === 'beginner' || showHints;
  return `<div class="assist"><h3>🤖 Forecast assistant</h3>${adv.lines.map(l => `<p>${K.withTerms(esc(l))}</p>`).join('')}
    ${showAll ? `<p class="why"><b>Why:</b></p><ul>${adv.why.map(w => `<li>${K.withTerms(esc(w))}</li>`).join('')}</ul>${adv.hints.length ? `<p class="why"><b>Hints:</b></p><ul>${adv.hints.map(w => `<li>${K.withTerms(esc(w))}</li>`).join('')}</ul>` : ''}` : `<button class="btn" id="as-hints">💡 Show reasons and hints</button>`}
    <p class="note">The assistant reads the same models you see, so it can be off by the same amount.</p></div>`;
}
function dutiesHtml(p) {
  const diff = K.diffOf(p), rank = C.rankOf(p.xp);
  return `<h3>Your responsibilities</h3><ul class="duties">${K.DUTIES.map(d => { const on = K.dutyOn(rank, diff, d.key); return `<li class="${on ? 'on' : ''}">${on ? '✅' : '🔒'} ${esc(d.text)}${on ? '' : ` <small>(${esc(C.RANKS[d.rank].name)})</small>`}</li>`; }).join('')}</ul>${diff === 'advanced' ? '' : '<p class="note">More responsibilities unlock as you rank up. Advanced difficulty unlocks everything now.</p>'}`;
}
// the model run and assistant for the current shift (worked out once per shift)
function model() { const s = S(); const c = app.career; if (!c.model || c.modelFor !== s.id) { c.model = M.makeModel(app.sim.outlook, app.sim.scenario, s.id, C.officeBBox(s.office)); c.modelFor = s.id; c.rec = null; c.adv = null; } return c.model; }
function recommended() { const c = app.career; model(); return c.rec ||= M.modelOutlook(app.sim.outlook, c.model); }
function advice() { const c = app.career; model(); return c.adv ||= K.assistantAdvice(c.model, recommended(), app.sim.scenario, S().office, K.diffOf(P())); }
function useRecommended() {
  const s = S(); const o = JSON.parse(JSON.stringify(recommended())); o.date = s.date; o.forecaster = { name: P().name, experience: C.RANKS[C.rankOf(P().xp)].name, office: '' };
  s.draft = o; s.recHash = JSON.stringify({ c: o.categorical, t: o.tornado, w: o.wind, h: o.hail });
  if (!s.disc || s.discAuto) { s.disc = K.autoDiscussion(advice(), app.sim.scenario); s.discAuto = true; }
  setOutlookSource(srcFor(s)); saveCareer(); ui.go('forecast'); ui.flash('Recommended outlook loaded. Check it, change anything you like, then Issue outlook.');
}

function reportHtml() {
  const s = S(), r = s?.result; if (!r) return dashHtml();
  const p = P(); const rp = C.rankProgress(p.xp);
  const bar = (k, v) => `<div class="sbar"><span>${k}</span><i><em style="width:${v ?? 0}%;background:${v >= 80 ? '#2fbf71' : v >= 55 ? '#ffb020' : '#ff5a5a'}"></em></i><b>${v == null ? '—' : v + '%'}</b></div>`;
  const xpRows = [['Completed shift', r.xp.shift], ['Outlook accuracy', r.xp.outlook], ['Accuracy bonus', r.xp.accuracyBonus], ['Warnings', r.xp.warnings], ['Verified PDS / emergency', r.xp.verifiedSpecial], ['Forecast discussion', r.xp.discussion], ['Major outbreak', r.xp.outbreak], ['Multiplayer', r.xp.multiplayer]].filter(x => x[1]);
  const w = r.warn;
  return `<div class="cwrap"><div class="chead row"><div><small>End-of-shift report · simulated weather</small><h1>${esc(C.fmtDay(s.date, true))} · ${s.office}</h1>
      <p>${r.events.tor} tornado${r.events.tor === 1 ? '' : 'es'}${r.events.maxEf >= 0 ? ` (strongest EF${r.events.maxEf})` : ''} · ${r.events.hail} hail and ${r.events.wind} wind reports in your area · ${r.truthRisk ? `the official outlook had a ${RISK_NAMES[r.truthRisk]} risk there` : 'the official outlook had no severe risk there'}</p></div>
      <div class="btnrow r"><button class="btn pri" id="cr-next">▶ Next shift</button><button class="btn" id="cr-dash">Dashboard</button></div></div>
    ${s.unscored ? `<p class="note bad">${esc(s.unscored)}</p>` : `<div class="crhead"><div class="xpgain">+${r.xpTotal} XP</div>${s.rankUp ? `<div class="rankup">Promoted to <b>${esc(s.rankUp)}</b>!</div>` : ''}${(s.got || []).map(a => `<div class="newach">🏅 ${esc(a.name)}</div>`).join('')}
      <div class="xpbar small"><div><b>${esc(C.RANKS[rp.i].name)}</b><span>${p.xp.toLocaleString()} XP${rp.next ? ` · ${rp.need.toLocaleString()} to ${esc(rp.next)}` : ''}</span></div><i><em style="width:${(rp.frac * 100).toFixed(1)}%"></em></i></div></div>`}
    <div class="cgrid3">
      <div class="panel"><h3>Outlook · ${r.issued ? r.outlookScore + '%' : 'not issued'}</h3>${r.issued ? `${bar('Risk placement and level', r.parts.cat)}${bar('Tornado probabilities', r.parts.tor)}${bar('Wind probabilities', r.parts.wind)}${bar('Hail probabilities', r.parts.hail)}
        ${r.update != null ? `<p class="note">Your latest update scored ${r.update}% on what happened after it (counts for a quarter).</p>` : ''}<p class="note">The official simulated outlook scored ${r.expert}% on the same day. Your highest risk: ${CAT_SHORT[r.fcMax] || 'none'}; the storms supported about ${CAT_SHORT[r.obsMax] || 'none'}.</p>` : '<p class="dim">You did not issue an outlook this shift, so it earned no outlook XP.</p>'}</div>
      <div class="panel"><h3>Warnings · ${w.score}%</h3>${bar('Events warned (probability of detection)', Math.round(w.pod * 100))}${bar('Warnings that verified', w.nW ? Math.round((1 - w.far) * 100) : null)}${bar('Tornado lead time', w.torEvents ? Math.min(100, Math.round(w.lead / 15 * 100)) : null)}
        <div class="kv"><span>Tornadoes warned</span><b>${w.torHit} of ${w.torEvents}</b><span>Average lead time</span><b>${w.torHit ? Math.round(w.lead) + ' min' : '—'}</b><span>Severe reports covered</span><b>${w.sevHit} of ${w.sevEvents}</b><span>False alarms</span><b>${w.falseAl} of ${w.nW}</b>${w.pdsOk + w.pdsBad ? `<span>PDS warnings verified</span><b>${w.pdsOk} of ${w.pdsOk + w.pdsBad}</b>` : ''}${w.emOk + w.emBad ? `<span>Emergencies verified</span><b>${w.emOk} of ${w.emOk + w.emBad}</b>` : ''}</div>
        ${!w.nEv && !w.nW ? '<p class="note">Nothing severe happened in your area and you issued no warnings: correct.</p>' : ''}</div>
      <div class="panel"><h3>Discussion · ${r.disc.score}%</h3><p class="dim">${r.disc.words} words.</p>${r.disc.notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}
        <h3>XP</h3><div class="kv">${xpRows.map(([k, v]) => `<span>${k}</span><b>+${v}</b>`).join('')}<span><b>Total</b></span><b>+${r.xpTotal}</b></div></div>
    </div>
    ${r.feedback ? `<div class="cgrid3 fb"><div class="panel"><h3>👍 What went well</h3><ul>${r.feedback.good.map(x => `<li>${K.withTerms(esc(x))}</li>`).join('')}</ul></div>
      <div class="panel"><h3>🔧 What to improve</h3>${r.feedback.better.length ? `<ul>${r.feedback.better.map(x => `<li>${K.withTerms(esc(x))}</li>`).join('')}</ul>` : '<p class="dim">Nothing major. Nice work.</p>'}</div>
      <div class="panel"><h3>💡 Next time</h3><ul>${r.feedback.tips.map(x => `<li>${K.withTerms(esc(x))}</li>`).join('')}</ul><p class="note">Graded on ${esc(K.DIFFICULTY[r.difficulty]?.name || '')} difficulty${r.assisted ? ' · used the recommended outlook unchanged (outlook XP reduced)' : ''}.</p></div></div>` : ''}
    <div class="cgrid2b"><div class="panel cbmap small"><h3>Your outlook vs what happened</h3><div class="mapwrap"><canvas id="cr-mine"></canvas><div class="credit">Lines: tornado tracks · dots: hail (green) and wind (blue) reports</div></div></div>
      <div class="panel cbmap small"><h3>Official simulated outlook</h3><div class="mapwrap"><canvas id="cr-truth"></canvas><div class="credit">Simulated · not a real outlook</div></div></div></div>
  </div>`;
}

// ---------- multiplayer screens ----------
let serverInfo = null;
function serversHtml() {
  const c = serverInfo || {};
  return `<div class="cwrap"><div class="chead row"><div><small>Multiplayer · simulated weather</small><h1>Servers</h1><p>Up to ${N.SERVER_CAP} forecasters per server. Pick an office when you join (up to ${OFFICE_CAP} people each). Everyone on a server forecasts the same weather; a new day starts every 90 minutes.</p></div>
    <div class="btnrow r"><button class="btn" id="cs-refresh">↻ Refresh</button><button class="btn" id="cs-dash">Dashboard</button></div></div>
    <p class="note" id="cs-msg">${esc(msg)}</p>${N.accountMode() ? `<p class="note"><a href="#" id="ca-server">Server settings</a></p>${serverSettingsHtml(true)}` : ''}
    <div class="srvgrid">${N.SERVERS.map(sv => { const n = (c[sv.id] || []).length; return `<div class="panel srv"><h3>${esc(sv.name)}</h3><p><b>${serverInfo ? n : '…'}</b> / ${N.SERVER_CAP} online</p>
      <div class="srvwho">${(c[sv.id] || []).slice(0, 8).map(x => `<span title="${esc(x.name)} · ${esc(x.office || '')}">${esc(x.avatar || '🌪️')}</span>`).join('')}</div>
      <button class="btn pri" data-join="${sv.id}" ${n >= N.SERVER_CAP ? 'disabled' : ''}>${n >= N.SERVER_CAP ? 'Full' : 'Join'}</button></div>`; }).join('')}</div></div>`;
}
function lobbyHtml() {
  const mp = app.career.mp; if (!mp) return serversHtml();
  const taken = officeTaken(); const sd = C.serverDay(mp.server); const mins = Math.max(0, Math.round((sd.endsAt - Date.now()) / 60000));
  const s = S();
  return `<div class="cwrap"><div class="chead row"><div><small>Multiplayer · ${esc(serverName(mp.server))} · simulated weather</small><h1>Pick your office</h1><p>${mp.peers.length} / ${N.SERVER_CAP} online · today's weather: ${esc(C.fmtDay(C.seasonDay(sd.seed, sd.year, sd.d).day.date, true))} · next day in ${mins} min</p></div>
    <div class="btnrow r">${mp.office ? `<button class="btn pri" id="cl-start">${s?.server === mp.server && s.phase !== 'report' ? '▶ Back to my shift' : '▶ Start shift at ' + mp.office}</button>` : ''}<button class="btn" id="cl-leave">Leave server</button></div></div>
    <p class="note" id="cl-msg">${esc(msg)}</p>
    <div class="offgrid">${C.OFFICES.map(o => { const who = taken[o.id] || []; const mine = mp.office === o.id; const full = who.length >= OFFICE_CAP && !mine;
      return `<button class="offcard${mine ? ' mine' : ''}${full ? ' full' : ''}" data-off="${o.id}" ${full ? 'disabled' : ''}><b>${o.id}</b><span>${esc(o.name)}</span><small>${esc(o.city)} · ${C.officeCounties(o.id).length} counties</small>
        <em>${who.map(w => `<i title="${esc(w.name)}">${esc(w.avatar)}</i>`).join('')}${'<i class="free"></i>'.repeat(Math.max(0, OFFICE_CAP - who.length))}</em></button>`; }).join('')}</div></div>`;
}

// ---------- wiring ----------
function wire() {
  const on = (id, ev, fn) => { const e = $(id); if (e) e[ev] = fn; };
  document.querySelectorAll('#career-root [data-av]').forEach(b => b.onclick = () => { document.querySelectorAll('#career-root [data-av]').forEach(x => x.classList.toggle('on', x === b)); });
  document.querySelectorAll('#career-root [data-col]').forEach(b => b.onclick = () => { document.querySelectorAll('#career-root [data-col]').forEach(x => x.classList.toggle('on', x === b)); });
  const pickedAv = () => document.querySelector('#career-root [data-av].on')?.dataset.av, pickedCol = () => document.querySelector('#career-root [data-col].on')?.dataset.col;
  on('cf-login', 'onsubmit', async e => { e.preventDefault(); const err = await loginLocal($('li-user').value, $('li-pw').value); if (err) { $('li-msg').textContent = err; return; } msg = ''; screen = 'dash'; render(); });
  on('cf-new', 'onsubmit', async e => { e.preventDefault(); const err = await createLocal({ user: $('na-user').value, name: $('na-name').value, pw: $('na-pw').value, pw2: $('na-pw2').value, office: $('na-office').value, difficulty: $('na-diff').value, avatar: pickedAv(), color: pickedCol() }); if (err) { $('na-msg').textContent = err; return; } screen = 'dash'; render(); });
  on('cf-online', 'onsubmit', e => { e.preventDefault(); const name = $('na-name').value.trim(); if (!name) { $('na-msg').textContent = 'Pick a forecaster name.'; return; } createOnline({ name, office: $('na-office').value, difficulty: $('na-diff').value, avatar: pickedAv(), color: pickedCol() }); screen = 'dash'; render(); });
  on('ca-login', 'onsubmit', async e => { e.preventDefault(); $('ai-msg').textContent = 'Logging in…'; const err = await N.signIn($('ai-user').value, $('ai-pw').value); if (err) { $('ai-msg').textContent = err; return; } msg = ''; await pickStartScreen(); render(); });
  on('ca-new', 'onsubmit', async e => {
    e.preventDefault(); const m = $('an-msg'); const name = $('na-name').value.trim();
    if ($('an-pw').value !== $('an-pw2').value) { m.textContent = "The passwords don't match."; return; }
    if (!name) { m.textContent = 'Pick a forecaster name.'; return; }
    m.textContent = 'Creating your account…';
    const err = await N.signUp($('an-user').value, $('an-pw').value); if (err) { m.textContent = err; return; }
    const existing = await N.loadOnlineProfile();
    if (existing) app.career.profile = existing; else createOnline({ name, office: $('na-office').value, difficulty: $('na-diff').value, avatar: pickedAv(), color: pickedCol() });
    msg = ''; screen = 'dash'; render();
  });
  on('ca-offline', 'onclick', e => { e.preventDefault(); setOffline(true); pickStartScreen().then(render); });
  on('cl-online', 'onclick', e => { e.preventDefault(); setOffline(false); pickStartScreen().then(render); });
  on('ca-server', 'onclick', e => { e.preventDefault(); const f = $('ss-form'); if (f) f.hidden = !f.hidden; });
  on('ss-form', 'onsubmit', async e => { e.preventDefault(); const u = $('ss-url').value.trim(), k = $('ss-key').value.trim(); if (!/^https:\/\/[^/]+/.test(u) || k.length < 20) { msg = 'Paste the full Project URL (https://…) and the anon key.'; render(); return; } await reconnect(u, k); });
  on('ss-reset', 'onclick', async () => { await reconnect('', ''); });
  on('cd-start', 'onclick', () => startSoloShift());
  on('cd-resume', 'onclick', () => resumeShift());
  on('cd-servers', 'onclick', () => openServers());
  on('cd-logout', 'onclick', () => logout());
  on('cd-office', 'onchange', e => { P().office = e.target.value; saveCareer(); msg = `Home office changed to ${e.target.value}. Your next solo shift forecasts there.`; render(); });
  on('cb-ol', 'onclick', () => ui.go('forecast'));
  on('cb-dash', 'onclick', () => { screen = 'dash'; render(); });
  document.querySelectorAll('#cb-tabs [data-g]').forEach(b => b.onclick = () => { gLayer = b.dataset.g; document.querySelectorAll('#cb-tabs [data-g]').forEach(x => x.classList.toggle('on', x === b)); guideLegend(); const d = $('cb-desc'); if (d) d.textContent = M.PRODUCTS[gLayer].simple; tutEvent('click'); });
  on('cb-hour', 'oninput', e => { setHour(+e.target.value); });
  on('cb-play', 'onclick', e => { gPlay = gPlay ? 0 : 1; e.target.textContent = gPlay ? '❚❚' : '▶'; });
  on('cb-rec', 'onclick', () => useRecommended());
  on('as-hints', 'onclick', () => { showHints = true; render(); });
  on('cd-diff', 'onchange', e => { P().difficulty = e.target.value; app.career.adv = null; saveCareer(); msg = `Difficulty set to ${K.DIFFICULTY[e.target.value].name}.`; render(); });
  on('cd-sugg', 'onchange', e => { P().noSuggest = !e.target.checked; saveCareer(); });
  document.querySelectorAll('#career-root [data-tut]').forEach(b => b.onclick = () => startTutorial(b.dataset.tut));
  wireTerms($('career-root'));
  on('cr-next', 'onclick', () => { app.career.shift = null; saveCareer(); if (app.career.mp) { screen = 'lobby'; render(); } else startSoloShift(); });
  on('cr-dash', 'onclick', () => { app.career.shift = null; saveCareer(); screen = app.career.mp ? 'lobby' : 'dash'; render(); });
  on('cs-refresh', 'onclick', () => openServers());
  on('cs-dash', 'onclick', () => { screen = 'dash'; render(); });
  document.querySelectorAll('#career-root [data-join]').forEach(b => b.onclick = () => joinServer(b.dataset.join));
  on('cl-leave', 'onclick', () => { leaveServer(); screen = 'dash'; render(); });
  on('cl-start', 'onclick', () => startServerShift());
  document.querySelectorAll('#career-root [data-off]').forEach(b => b.onclick = () => pickOffice(b.dataset.off));
  if (screen === 'dash') requestAnimationFrame(drawCharts);
  if (screen === 'brief') { gmv = new MapView($('cb-canvas'), { style: 'outlook', minZoom: 3 }); gFitted = false; guideLegend(); gmv.bus.on('hover', (p, ll) => { gHover = ll; }); gmv.canvas.addEventListener('pointerleave', () => { gHover = null; }); }
  if (screen === 'report') requestAnimationFrame(drawReportMaps);
}

// ---------- shifts ----------
function blankOutlook(date) { return { date, valid: '1200Z–1200Z', risk: 0, setup: '', timing: '', discussion: '', categorical: [], tstm: [], tornado: [], wind: [], hail: [], sig: { tornado: [], wind: [], hail: [] }, forecaster: { name: P().name, experience: C.RANKS[C.rankOf(P().xp)].name, office: '' } }; }

async function reconnect(url, key) {
  if (app.career.mp) leaveServer(true);
  N.setServerConfig(url, key); app.career.profile = null; app.career.shift = null; setOffline(false);
  screen = 'loading'; render(); await N.initOnline();
  msg = N.online.mode === 'account' ? '' : N.online.error ? "Couldn't load the server connection: " + N.online.error : '';
  await pickStartScreen(); render();
}
function startSoloShift() {
  const p = P(); if (app.career.mp) leaveServer(true);
  let nd = C.nextSoloDay(p);
  if (nd.endOfSeason) { const got = C.completeSeason(p); msg = `Season complete! +500 XP${got.length ? ' · 🏅 ' + got.map(a => a.name).join(', ') : ''}. A new season begins.`; saveCareer(); nd = C.nextSoloDay(p); }
  const ref = { seed: p.season.seed, year: p.season.year, d: nd.d };
  app.career.shift = { id: `${p.id}:${ref.year}:${ref.d}:${p.office}`, ref, date: nd.date, office: p.office, server: null, phase: 'brief', outlooks: [], draft: blankOutlook(nd.date), disc: '', simT: 0, events: [] };
  loadShift(); screen = 'brief'; render(); ui.go('career');
}
function resumeShift() { loadShift(true); if (S().phase === 'brief') { screen = 'brief'; render(); } else ui.go('radar'); }
function startServerShift() {
  const mp = app.career.mp; const p = P(); const sd = C.serverDay(mp.server);
  if (S()?.server === mp.server && S().block === sd.block && S().phase !== 'report') { resumeShift(); return; }
  const id = `${p.id}:srv:${mp.server}:${sd.block}`;
  const date = C.seasonDay(sd.seed, sd.year, sd.d).day.date;
  app.career.shift = { id, ref: { seed: sd.seed, year: sd.year, d: sd.d }, block: sd.block, date, office: mp.office, server: mp.server, phase: 'brief', outlooks: [], draft: blankOutlook(date), disc: '', simT: 0, events: [],
    unscored: p.history.some(h => h.id === id) ? 'You already worked this server day, so this one is for practice (no XP). A new day starts every 90 minutes.' : null };
  loadShift(); screen = 'brief'; render(); ui.go('career');
}
// load the shift's weather into the simulator and hook up career mode
function loadShift(resume) {
  const s = S(); const offices = humanOffices();
  const sc = C.shiftScenario(s.ref, offices, s.server ? serverName(s.server) : 'Career');
  sc.events = (s.events || []).slice();
  loadScenario(sc);
  if (resume && s.simT) app.sim.runTo(s.simT);
  if (s.phase === 'report') s.phase = 'live';
  app.career.model = null; app.career.dismissed = new Map(); app.career.sugg = null; app.career.lastCheck = -1;
  setOutlookSource(srcFor(s));
  app.careerOutlookEdit = true;
  app.hudRisk = () => { const o = s.outlooks.at(-1)?.o; return o ? outlookRisk(o) : 0; };
  app.radarExtra = (view, ctx) => { for (const id of humanOffices()) if (id !== s.office) drawOfficeEdges(ctx, view, id, 'rgba(255,255,255,.35)', 1.2); drawOfficeEdges(ctx, view, s.office, '#7fd3ff', 2.4);
    if (app.suggPoly) { ctx.save(); ctx.setLineDash([8, 6]); ctx.lineWidth = 3; ctx.strokeStyle = app.career.sugg?.type === 'TOR' ? '#ff4040' : '#ffd400'; ctx.beginPath(); app.suggPoly.forEach(([x, y], i) => { const [a, b] = view.project(x, y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.closePath(); ctx.stroke(); ctx.restore(); } };
  app.careerBlockPlay = () => { if (!s.outlooks.length && !s.skipOutlook) { ui.flash('Issue your outlook first (Outlook tab)'); return true; } if (s.phase === 'brief') s.phase = 'live'; return false; };
  app.careerWarnCheck = pts => {
    const inside = pts.filter(([x, y]) => C.officeAt(x, y).id === s.office).length;
    if (inside < pts.length * 0.6) { ui.flash(`Warnings must be inside your office (${s.office}). Draw it over your counties.`); return false; }
    return true;
  };
  app.careerOffice = s.office;
  app.onPlayerWarning = ev => sendWarning(ev);
  const off = C.officeById(s.office); app.zone = off.zone; setTimeout(() => ui.centerOn(off.lon, off.lat, 6.6), 50);
  careerModeUi();
}
// the career outlook editor: edits your own draft, with model guidance under it
function srcFor(s) {
  return {
    get: () => s.draft,
    set: o => { s.draft = o; saveCareer(); ui.bus?.emit?.('outlook-change'); tutEvent('outlook-change'); },
    side: (el, o, editing) => outlookSide(el, o, editing),
    header: o => outlookHeader(o),
    bbox: () => { const b = C.officeBBox(s.office); return [b[0] - 2.5, b[1] - 1.5, b[2] + 2.5, b[3] + 1.5]; },
    under: (ctx, ov) => { if (olGuide !== 'off') M.drawProduct(ctx, ov, model(), olGuide, model().startH + 5, 0.6); drawOfficeEdges(ctx, ov, s.office, '#fff', 2.2); },
    fillAlpha: () => olGuide !== 'off' ? 0.55 : 0.92,
  };
}
function humanOffices() {
  const s = S(); const set = new Set(s ? [s.office] : []);
  if (app.career.mp) for (const p of app.career.mp.peers) if (p.presence?.office && !p.isMe) set.add(p.presence.office);
  return [...set];
}
function outlookHeader(o) {
  const s = S(); const r = outlookRisk(o);
  $('ol-h').textContent = 'Your outlook'; $('ol-sub').textContent = `${C.fmtDay(s.date, true)} · ${r ? RISK_NAMES[r] + ' risk' : 'no severe risk'} in your draft · simulated`;
  $('ol-fc').textContent = `${P().name} · ${C.RANKS[C.rankOf(P().xp)].name}`; $('ol-office').textContent = `${s.office} · ${C.officeById(s.office).name}`;
  $('ol-role').textContent = 'Forecaster';
}
function outlookSide(el, o, editing) {
  const s = S(); const live = s.phase === 'live' && app.sim.t > 0; const p = P(); const diff = K.diffOf(p), rank = C.rankOf(p.xp);
  const prods = M.PRODUCT_SETS[diff]; const adv = diff !== 'advanced' ? advice() : null;
  const need = [!K.dutyOn(rank, diff, 'tor') && 'tornado', !K.dutyOn(rank, diff, 'windhail') && 'wind and hail'].filter(Boolean);
  el.innerHTML = `<div><h2>Your outlook</h2><p class="note">Draw your forecast for your office area (white outline).${need.length ? ` At your rank, ${need.join(' and ')} chances are filled in from your categorical areas, so you only need the Categorical map.` : ''}</p></div>
    ${diff === 'beginner' ? `<div class="btnrow"><button class="btn pri" id="co-rec">✨ Use recommended outlook</button></div>` : ''}
    ${adv ? `<div class="assist small"><b>🤖 Assistant:</b> ${K.withTerms(esc(adv.lines[0]))}${diff === 'intermediate' && !showHints ? ' <a href="#" id="co-hints">Hints</a>' : `<ul>${adv.hints.map(h => `<li>${K.withTerms(esc(h))}</li>`).join('')}</ul>`}</div>` : ''}
    <label class="field">Model guidance under the map<select id="co-guide"><option value="off">Off</option>${prods.map(k => `<option value="${k}" ${olGuide === k ? 'selected' : ''}>${esc(M.PRODUCTS[k].name)} (peak hour)</option>`).join('')}</select></label>
    <label class="field">Forecast discussion<textarea id="co-disc" rows="7" placeholder="What's the setup? Where and when will storms form, what mode, and which hazards?">${esc(s.disc || '')}</textarea></label>
    ${diff !== 'advanced' ? '<div class="btnrow" style="margin-top:-4px"><button class="btn" id="co-write">✍️ Write it for me</button></div>' : ''}
    <div class="btnrow"><button class="btn pri" id="co-issue">${s.outlooks.length ? '↻ Issue update' : '📣 Issue outlook'}</button>${!s.outlooks.length ? '<button class="btn" id="co-skip">Skip the outlook</button>' : ''}</div>
    <p class="note" id="co-msg">${s.outlooks.length ? `Issued ${s.outlooks.length === 1 ? 'once' : s.outlooks.length + ' times'}. ${live ? 'Updates count for a quarter of your outlook grade and are judged on what happens after you issue them.' : 'Go to Radar and press Play to start the day.'}` : 'Your first outlook is graded on the whole day. Leave the map empty if you expect nothing severe.'}</p>
    ${s.outlooks.length ? `<div class="btnrow"><button class="btn" id="co-radar">Go to Radar ▶</button></div>` : ''}
    <p class="note">Simulated outlook · not a real forecast.</p>`;
  const on = (id, ev, fn) => { const e = $(id); if (e) e[ev] = fn; };
  on('co-guide', 'onchange', e => { olGuide = e.target.value; });
  on('co-disc', 'oninput', e => { s.disc = e.target.value; s.discAuto = false; clearTimeout(saveTimer2); saveTimer2 = setTimeout(saveCareer, 800); });
  on('co-rec', 'onclick', () => useRecommended());
  on('co-hints', 'onclick', e => { e.preventDefault(); showHints = true; outlookSide(el, o, editing); });
  on('co-write', 'onclick', () => { s.disc = K.autoDiscussion(advice(), app.sim.scenario); s.discAuto = true; $('co-disc').value = s.disc; saveCareer(); });
  on('co-issue', 'onclick', () => {
    s.outlooks.push({ t: app.sim.t, o: JSON.parse(JSON.stringify(s.draft)) });
    if (s.outlooks.length === 1) s.assisted = !!s.recHash && s.recHash === JSON.stringify({ c: s.draft.categorical, t: s.draft.tornado, w: s.draft.wind, h: s.draft.hail });
    if (s.phase === 'brief') s.phase = 'live';
    saveCareer(); ui.flash(s.outlooks.length === 1 ? 'Outlook issued' : 'Outlook update issued'); outlookSide(el, o, editing); tutEvent('issued');
    if (app.career.mp) chatSystem(`${P().name} issued ${s.outlooks.length === 1 ? 'an outlook' : 'an outlook update'} for ${s.office} (${RISK_NAMES[outlookRisk(s.draft)]} risk)`, true);
  });
  on('co-skip', 'onclick', () => { s.skipOutlook = true; s.phase = 'live'; saveCareer(); ui.go('radar'); });
  on('co-radar', 'onclick', () => ui.go('radar'));
  wireTerms(el);
}
let saveTimer2 = 0;

// end of the day (or Skip day): grade it, give XP once, show the report
export function careerEndShift() {
  const s = S(); if (!s || s.phase === 'report') return;
  if (!app.sim.done) app.sim.runTo(app.sim.endT);
  ui.setPlaying(false);
  const mine = app.sim.warnings.filter(w => w.manual && !w.remote && w.ownerOffice === s.office);
  s.warnCounts = { all: mine.length, tor: mine.filter(w => w.type === 'TOR').length, svr: mine.filter(w => w.type === 'SVR').length, ffw: mine.filter(w => w.type === 'FFW').length, pds: mine.filter(w => w.tag === 'pds').length, tore: mine.filter(w => w.tag === 'emergency').length };
  const res = C.evaluateShift(app.sim, s.office, s.outlooks, s.disc, { multiplayer: !!s.server, difficulty: K.diffOf(P()), rank: C.rankOf(P().xp), assisted: !!s.assisted });
  const ev = C.officeEvents(app.sim, s.office); const evPts = [...ev.torPts, ...ev.hail, ...ev.wind].map(p => [p[0], p[1]]);
  res.feedback = K.feedback(res, s, K.diffOf(P()), s.outlooks[0]?.o || null, evPts);
  doneSugg();
  s.result = res; s.phase = 'report';
  const obb = C.officeBBox(s.office), nearO = ([x, y]) => x > obb[0] - 1 && x < obb[2] + 1 && y > obb[1] - 1 && y < obb[3] + 1;
  s.reportData = { mine: s.outlooks[0]?.o || null, truth: app.sim.outlook, tracks: app.sim.tornadoes.filter(t => t.track.some(nearO)).slice(0, 80).map(t => t.track.filter((_, i) => i % 2 === 0 || i === t.track.length - 1).map(p => [+p[0].toFixed(3), +p[1].toFixed(3)])), reps: (app.sim.reports || []).filter(r => C.officeAt(r.lon, r.lat).id === s.office).slice(0, 400).map(r => [r.type === 'hail' ? 1 : 2, r.lon, r.lat]) };
  if (!s.unscored) {
    const out = C.applyShift(P(), s, res); s.got = out.got || []; s.rankUp = out.rankUp;
    if (!s.server) P().season.d = s.ref.d;
    if (app.career.mp) chatSystem(`${P().name} finished the shift at ${s.office}: outlook ${res.issued ? res.outlookScore + '%' : '—'}, warnings ${res.warn.score}%, +${res.xpTotal} XP`, true);
  }
  saveCareer(); screen = 'report'; render(); ui.go('career');
}
export function careerCheckEnd() { if (inCareer() && S() && S().phase === 'live' && app.sim?.done && app.sim.scenario.career) careerEndShift(); }

// ---------- maps ----------
function officeEdges(id) { if (!edgesCache.has(id)) edgesCache.set(id, outline(C.officeCounties(id))); return edgesCache.get(id); }
function drawOfficeEdges(ctx, view, id, col, w) {
  const e = officeEdges(id); if (!e.length) return;
  ctx.save(); ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = w + 2; ctx.beginPath();
  for (const [x1, y1, x2, y2] of e) { const [a, b] = view.project(x1, y1), [c, d] = view.project(x2, y2); ctx.moveTo(a, b); ctx.lineTo(c, d); }
  ctx.stroke(); ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke(); ctx.restore();
}
function guideLegend() {
  const el = $('cb-legend'); if (!el) return; const P0 = M.PRODUCTS[gLayer];
  if (gLayer === 'radar') { el.innerHTML = `<b style="font-weight:500">Simulated radar (dBZ)</b>${[[20, '#04e9e7'], [35, '#02fd02'], [45, '#fdf802'], [55, '#fd0000'], [65, '#f800fd']].map(([v, c]) => `<span><i style="background:${c}"></i>${v}</span>`).join('')}`; return; }
  const ramp = M.rampOf(gLayer);
  el.innerHTML = `<b style="font-weight:500">${esc(P0.short)}${P0.unit ? ' (' + esc(P0.unit) + ')' : ''}</b>` + ramp.slice(1).map(([v, c]) => `<span><i style="background:rgb(${c[0]},${c[1]},${c[2]})"></i>${gLayer === 'lcl' ? '<' : ''}${v}</span>`).join('');
}
function setHour(h) { gHour = h; const sl = $('cb-hour'); if (sl) sl.value = h; const l = $('cb-hl'); if (l) l.textContent = M.hourLabel(h); }
let lastPlay = 0;
export function frameCareer(now) {
  if (screen === 'report') { frameReport(); return; }
  if (screen === 'brief' && gmv && S()) {
    if (!gFitted) { if (gmv.w < 50) gmv.resize(); if (gmv.w < 50) return; const bb = C.officeBBox(S().office); gmv.fitBounds(bb[0] - 3, bb[1] - 2, bb[2] + 3, bb[3] + 2, 10); gFitted = true; }
    if (gPlay && now - lastPlay > 650) { lastPlay = now; setHour(gHour >= M.HOURS.at(-1) ? M.HOURS[0] : gHour + 1); }
    gmv.drawBase(); const ctx = gmv.ctx; const m = model();
    M.drawProduct(ctx, gmv, m, gLayer, gHour, gLayer === 'radar' ? 0.9 : 0.68);
    ctx.save(); ctx.strokeStyle = 'rgba(40,40,40,.6)'; ctx.lineWidth = 0.9; gmv._strokeLines(ctx, GEO.states); ctx.restore();
    drawOfficeEdges(ctx, gmv, S().office, '#fff', 2.4);
    gmv.drawLabels(ctx, {});
    const rd = $('cb-read');
    if (rd) {
      if (gHover) { const prods = M.PRODUCT_SETS[K.diffOf(P())].filter(k => k !== 'radar');
        const txt = prods.map(k => { const v = M.valueAt(m, k, gHour, gHover[0], gHover[1]); if (v == null) return ''; const d = k === 'lapse' || k === 'scp' || k === 'stp' ? 1 : 0; return `${M.PRODUCTS[k].short} ${v.toFixed(d)}${M.PRODUCTS[k].unit ? ' ' + M.PRODUCTS[k].unit : ''}`; }).filter(Boolean);
        const k = txt.join(' · '); if (rd.dataset.t !== k) { rd.textContent = k; rd.dataset.t = k; } rd.hidden = !k; }
      else rd.hidden = true;
    }
  }
}
function drawOl(view, o) {
  const ctx = view.ctx; view.drawBase();
  if (o) {
    ctx.save();
    const fill = (ring, col) => { view.pathLonLat(ctx, ring, true); ctx.fillStyle = col; ctx.globalAlpha = 0.9; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(30,30,30,.7)'; ctx.lineWidth = 1.2; ctx.stroke(); };
    (o.tstm || []).forEach(c => fill(c.ring, CAT_COLORS[0])); o.categorical.slice().sort((a, b) => a.level - b.level).forEach(c => fill(c.ring, CAT_COLORS[c.level]));
    ctx.restore();
  }
  ctx.save(); ctx.strokeStyle = 'rgba(40,40,40,.55)'; ctx.lineWidth = 0.9; view._strokeLines(ctx, GEO.states); ctx.restore();
}
function drawEvents(view, rd) {
  const ctx = view.ctx; ctx.save();
  for (const tr of rd.tracks) { if (tr.length < 2) continue; ctx.beginPath(); tr.forEach(([x, y], i) => { const [a, b] = view.project(x, y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.strokeStyle = '#000'; ctx.lineWidth = 4.5; ctx.stroke(); ctx.strokeStyle = '#ff2a2a'; ctx.lineWidth = 2.4; ctx.stroke(); }
  for (const [t, x, y] of rd.reps) { const [a, b] = view.project(x, y); ctx.fillStyle = t === 1 ? '#2fcf5a' : '#3d7dff'; ctx.beginPath(); ctx.arc(a, b, 3, 0, 7); ctx.fill(); }
  ctx.restore();
}
let reportViews = null;
function drawReportMaps() {
  const s = S(); const rd = s?.reportData; if (!rd) return;
  reportViews = [['cr-mine', rd.mine], ['cr-truth', rd.truth]].map(([id, o]) => { const el = $(id); return el ? { v: new MapView(el, { style: 'outlook', minZoom: 3 }), o, fit: false } : null; }).filter(Boolean);
}
function frameReport() {
  const s = S(); const rd = s?.reportData; if (!rd || !reportViews) return;
  const bb = C.officeBBox(s.office);
  for (const r of reportViews) {
    const v = r.v; if (!v.canvas.isConnected) continue;
    if (!r.fit) { if (v.w < 50) v.resize(); if (v.w < 50) continue; v.fitBounds(bb[0] - 1, bb[1] - 0.8, bb[2] + 1, bb[3] + 0.8, 8); r.fit = true; }
    drawOl(v, r.o); drawOfficeEdges(v.ctx, v, s.office, '#fff', 2); drawEvents(v, rd); v.drawLabels(v.ctx, {});
  }
}
function drawCharts() {
  if (chartsDrawn) return; chartsDrawn = true;
  const p = P(); const h = p.history.slice().reverse();
  let xp = 0; const xs = h.map(x => (xp += x.xp));
  const accs = h.filter(x => x.acc != null).map(x => x.acc);
  lineChart($('ch-xp'), xs.length ? [0, ...xs] : [0], '#3a7bff', v => Math.round(v).toLocaleString(), C.RANKS.map(r => r.xp));
  const avg = accs.map((_, i) => { const a = accs.slice(Math.max(0, i - 4), i + 1); return a.reduce((m, v) => m + v, 0) / a.length; });
  lineChart($('ch-acc'), accs, '#2fbf71', v => Math.round(v) + '%', null, [0, 100], avg);
}
function lineChart(cv, data, col, fmt, marks, range, data2) {
  if (!cv) return; const dpr = window.devicePixelRatio || 1; const w = cv.clientWidth || 300, h = cv.clientHeight || 160;
  cv.width = w * dpr; cv.height = h * dpr; const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement); const ink = css.getPropertyValue('--dim').trim() || '#9aa'; const line = css.getPropertyValue('--line').trim() || '#334';
  ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = ink;
  if (!data.length) { ctx.fillText('No data yet', 12, h / 2); return; }
  const lo = range ? range[0] : 0; let hi = range ? range[1] : Math.max(...data) * 1.1 || 1;
  if (marks && !range) { const nx = marks.find(m => m > Math.max(...data)); if (nx) hi = Math.max(hi, nx * 1.02); }
  const L = 46, R = 10, T = 10, B = 20, W = w - L - R, H = h - T - B;
  const X = i => L + (data.length > 1 ? i / (data.length - 1) : 0.5) * W, Y = v => T + H - (v - lo) / (hi - lo) * H;
  ctx.strokeStyle = line; ctx.lineWidth = 1;
  for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(w - R, Y(v)); ctx.stroke(); ctx.fillText(fmt(v), 4, Y(v) + 4); }
  if (marks) { ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(255,212,0,.5)'; for (const m of marks) if (m > lo && m < hi) { ctx.beginPath(); ctx.moveTo(L, Y(m)); ctx.lineTo(w - R, Y(m)); ctx.stroke(); } ctx.setLineDash([]); }
  const path = (arr, c, wdt, dots) => { ctx.strokeStyle = c; ctx.lineWidth = wdt; ctx.beginPath(); arr.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))); ctx.stroke(); if (dots && arr.length < 60) { ctx.fillStyle = c; arr.forEach((v, i) => { ctx.beginPath(); ctx.arc(X(i), Y(v), 2.4, 0, 7); ctx.fill(); }); } };
  path(data, data2 ? 'rgba(47,191,113,.45)' : col, data2 ? 1.2 : 2.2, true);
  if (data2) path(data2, col, 2.4, false);
  ctx.fillStyle = ink; ctx.fillText(data2 ? 'dots: each outlook · line: 5-shift average' : 'dashed: rank thresholds', L, h - 5);
}

// ---------- multiplayer ----------
async function openServers() {
  screen = 'servers'; msg = ''; serverInfo = null; render();
  serverInfo = await N.serverCounts() || {}; if (screen === 'servers') render();
}
async function joinServer(id) {
  msg = 'Joining…'; render();
  const counts = await N.serverCounts() || {};
  if ((counts[id] || []).filter(x => x.id !== N.online.uid).length >= N.SERVER_CAP) { msg = 'That server is full. Try another one.'; render(); return; }
  const r = await N.joinServerRoom(id);
  if (!r) { msg = N.accountMode() ? "Couldn't connect to the TempestX server. Check your internet and try again (a sleeping free server can take a moment)." : "Couldn't connect to the server. In the browser version, multiplayer needs people the artifact is shared with."; render(); return; }
  const muted = loadMutes();
  const mp = app.career.mp = { server: id, room: r, peers: r.peers(), office: null, chat: [], muted, chatOff: !!muted.__all, unsub: [], beat: 0 };
  mp.unsub.push(r.onPeers(ch => { mp.peers = ch.peers; if (ch.joined.some(p => !p.isMe)) resendWarnings(); applyHumanOffices(); if (screen === 'lobby') render(); renderPlayers(); }));
  mp.unsub.push(r.on('chat', m => onChat(m)));
  mp.unsub.push(r.on('warn', m => onRemoteWarning(m)));
  await r.presence(myPresence());
  if (mp.peers.length > N.SERVER_CAP) { msg = 'That server just filled up.'; leaveServer(true); render(); return; }
  mp.beat = setInterval(() => N.heartbeat(id, mp.office, P()), 60000); N.heartbeat(id, null, P());
  msg = ''; screen = 'lobby'; render(); renderChat(); careerModeUi();
  chatSystem(`${P().name} joined the server`, true);
}
function myPresence() { const p = P(), mp = app.career.mp; return { uid: N.online.uid, name: String(p.name).slice(0, 32), avatar: p.avatar, color: p.color, rank: C.rankOf(p.xp), office: mp?.office || null }; }
function officeTaken() { const out = {}; for (const p of app.career.mp?.peers || []) { const o = p.presence?.office; if (o && !p.isMe) (out[o] ||= []).push(p.presence); } if (app.career.mp?.office) (out[app.career.mp.office] ||= []).push(myPresence()); return out; }
function pickOffice(id) {
  const mp = app.career.mp; if (!mp) return;
  const taken = officeTaken(); if ((taken[id] || []).filter(x => x.uid !== N.online.uid).length >= OFFICE_CAP) { msg = `${id} is full (${OFFICE_CAP} people). Pick another office.`; render(); return; }
  const s = S(); if (s?.server === mp.server && s.phase === 'live' && s.office !== id) { msg = 'Finish (or end) your current shift before changing office.'; render(); return; }
  mp.office = id; mp.room.presence({ office: id }); N.heartbeat(mp.server, id, P()); msg = `You're at ${id}. Start your shift when ready.`; render();
}
export function leaveServer(quiet) {
  const mp = app.career.mp; if (!mp) return;
  if (!quiet) chatSystem(`${P().name} left the server`, true);
  mp.unsub.forEach(u => { try { u(); } catch { } }); clearInterval(mp.beat);
  try { mp.room.leave(); } catch { } N.leavePresence();
  app.career.mp = null; careerModeUi();
}
function applyHumanOffices() { if (app.sim?.scenario?.career) app.sim.scenario.career.offices = humanOffices(); }

// chat (text only: everything from others is shown with textContent)
const loadMutes = () => { try { return JSON.parse(localStorage.getItem(MUTE_KEY)) || {}; } catch { return {}; } };
const saveMutes = m => { try { localStorage.setItem(MUTE_KEY, JSON.stringify(m)); } catch { } };
function onChat(m) {
  const mp = app.career.mp; if (!mp || !m.data || typeof m.data !== 'object') return;
  const d = m.data; const uid = m.by || String(d.uid || m.peer);
  const item = { me: m.isMe, uid, name: String(d.name || 'Someone').slice(0, 32), avatar: String(d.avatar || '🌪️').slice(0, 4), office: String(d.office || '').slice(0, 4), text: String(d.text || '').slice(0, 400), sys: !!d.sys, t: Date.now() };
  mp.chat.push(item); if (mp.chat.length > 150) mp.chat.shift();
  renderChat();
}
function chatSystem(text, broadcast) {
  const mp = app.career.mp; if (!mp) return;
  if (broadcast) mp.room.emit('chat', { sys: true, text: text.slice(0, 300), name: 'Server', uid: N.online.uid }).catch(() => { });
}
function sendChat(text) {
  const mp = app.career.mp; text = text.trim(); if (!mp || !text) return;
  const p = P(); mp.room.emit('chat', { text: text.slice(0, 400), name: p.name, avatar: p.avatar, office: mp.office || '', uid: N.online.uid }).catch(() => { flashChat(N.accountMode() ? 'Message not sent. Check your connection.' : 'Message not sent (you may need Contributor or Editor access).'); });
}
function flashChat(t) { const e = $('mpc-note'); if (e) { e.textContent = t; setTimeout(() => { if (e.textContent === t) e.textContent = ''; }, 4000); } }
function renderChat() {
  const mp = app.career.mp; const box = $('mpchat'); if (!box) return; box.hidden = !(inCareer() && mp);
  if (!mp) return;
  if (!box.dataset.built) {
    box.dataset.built = 1;
    box.innerHTML = `<div class="mpc-h"><b id="mpc-title"></b><button class="tb" id="mpc-mute" title="Mute or unmute all chat"></button><button class="tb" id="mpc-players" title="Players and mute">👥</button><button class="tb" id="mpc-min" title="Minimize">–</button></div>
      <div class="mpc-players" id="mpc-plist" hidden></div><div class="mpc-log" id="mpc-log"></div><p class="mpc-note" id="mpc-note"></p>
      <form class="mpc-in" id="mpc-form"><input id="mpc-text" maxlength="400" placeholder="Message the server…" autocomplete="off"><button class="btn pri" type="submit">Send</button></form>`;
    $('mpc-form').onsubmit = e => { e.preventDefault(); sendChat($('mpc-text').value); $('mpc-text').value = ''; };
    $('mpc-mute').onclick = () => { const m = app.career.mp; m.chatOff = !m.chatOff; m.muted.__all = m.chatOff; saveMutes(m.muted); renderChat(); };
    $('mpc-players').onclick = () => { const l = $('mpc-plist'); l.hidden = !l.hidden; renderPlayers(); };
    $('mpc-min').onclick = () => box.classList.toggle('min');
    $('mpc-text').addEventListener('keydown', e => e.stopPropagation());
  }
  $('mpc-title').textContent = `${serverName(mp.server)} · ${mp.peers.length} online`;
  $('mpc-mute').textContent = mp.chatOff ? '🔇' : '🔊';
  const log = $('mpc-log'); log.textContent = '';
  if (mp.chatOff) { const p = document.createElement('p'); p.className = 'sys'; p.textContent = 'Chat is muted. Press 🔇 to turn it back on.'; log.appendChild(p); return; }
  for (const c of mp.chat) {
    if (!c.me && mp.muted[c.uid]) continue;
    const p = document.createElement('p'); p.className = c.sys ? 'sys' : c.me ? 'me' : '';
    if (c.sys) p.textContent = c.text;
    else { const b = document.createElement('b'); b.textContent = `${c.avatar} ${c.name}${c.office ? ' · ' + c.office : ''}: `; p.appendChild(b); p.appendChild(document.createTextNode(c.text)); }
    log.appendChild(p);
  }
  log.scrollTop = log.scrollHeight;
}
function renderPlayers() {
  const mp = app.career.mp; const l = $('mpc-plist'); if (!mp || !l || l.hidden) return;
  l.textContent = '';
  const seen = new Set();
  for (const p of mp.peers) {
    const pr = p.presence || {}; const uid = p.by || pr.uid || p.peer; if (seen.has(uid)) continue; seen.add(uid);
    const row = document.createElement('div'); row.className = 'pl';
    const s = document.createElement('span'); s.textContent = `${pr.avatar || '🌪️'} ${pr.name || 'Someone'}${p.isMe ? ' (you)' : ''} · ${pr.office || 'no office'} · ${C.RANKS[pr.rank | 0]?.name || ''}`; row.appendChild(s);
    if (!p.isMe) { const b = document.createElement('button'); b.className = 'tb'; b.textContent = mp.muted[uid] ? 'Unmute' : 'Mute'; b.onclick = () => { if (mp.muted[uid]) delete mp.muted[uid]; else mp.muted[uid] = 1; saveMutes(mp.muted); renderPlayers(); renderChat(); }; row.appendChild(b); }
    l.appendChild(row);
  }
}
// warnings other players issue show up on everyone's radar (they're labeled with the forecaster)
function sendWarning(ev) {
  const mp = app.career.mp, s = S(); if (!mp || !s || s.server !== mp.server) return;
  const poly = ev.poly.slice(0, 40).map(([x, y]) => [+x.toFixed(3), +y.toFixed(3)]);
  const data = { id: ev.id, block: s.block, type: ev.type, tag: ev.tag || null, poly, dur: ev.durMin || 30, office: s.office, name: P().name, desc: String(ev.desc || '').slice(0, 300) };
  (mp.sent ||= []).push({ data, until: Date.now() + data.dur * 60000 / Math.max(1, app.speed) });
  mp.room.emit('warn', data).catch(() => { });
}
function resendWarnings() { const mp = app.career.mp; if (!mp?.sent) return; mp.sent = mp.sent.filter(x => x.until > Date.now()); for (const x of mp.sent) mp.room.emit('warn', x.data).catch(() => { }); }
function onRemoteWarning(m) {
  if (m.isMe) return; const s = S(); const d = m.data; if (!s || !d || typeof d !== 'object' || d.block !== s.block || !app.sim?.scenario?.career) return;
  const id = 'R-' + String(d.id).slice(0, 40); if (app.sim.scenario.events.some(e => e.id === id)) return;
  if (!Array.isArray(d.poly) || d.poly.length < 3 || d.poly.length > 40 || !d.poly.every(p => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]))) return;
  const type = ['TOR', 'SVR', 'FFW', 'SMW', 'SPS'].includes(d.type) ? d.type : null; if (!type) return;
  const tag = type === 'TOR' && ['radar', 'observed', 'pds', 'emergency'].includes(d.tag) ? d.tag : null;
  app.sim.addEvent({ kind: 'warning', id, type, tag, poly: d.poly, durMin: Math.min(120, Math.max(5, +d.dur || 30)), desc: `Issued by ${String(d.name || 'another forecaster').slice(0, 32)} (${String(d.office || '').slice(0, 4)}). ${String(d.desc || '')}`, remote: String(d.name || '').slice(0, 32) || 'player', ownerOffice: String(d.office || '').slice(0, 4) });
}
export { renderChat };

// ---------- term explanations (hover or tap a dotted word) ----------
function wireTerms(root) {
  if (!root) return;
  root.querySelectorAll('.term').forEach(t => {
    const show = () => { const tip = $('termtip'); tip.textContent = ''; const b = document.createElement('b'); b.textContent = t.dataset.term; tip.append(b, document.createTextNode(' ' + (K.GLOSSARY[t.dataset.term] || ''))); tip.hidden = false;
      const r = t.getBoundingClientRect(); tip.style.left = Math.min(window.innerWidth - 300, Math.max(8, r.left)) + 'px'; tip.style.top = (r.bottom + 6 + 120 > window.innerHeight ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + 'px'; };
    const hide = () => { $('termtip').hidden = true; };
    t.onmouseenter = show; t.onfocus = show; t.onmouseleave = hide; t.onblur = hide; t.onclick = e => { e.stopPropagation(); show(); };
  });
}

// ---------- tutorials ----------
let tut = null;
export function startTutorial(id) {
  const lesson = K.TUTORIALS.find(t => t.id === id); if (!lesson) return;
  if (lesson.needShift && !(S() && S().phase !== 'report')) { startSoloShift(); setTimeout(() => startTutorial(id), 600); return; }
  tut = { lesson, i: 0 }; showStep();
}
function showStep() {
  const box = $('tutbox'), hl = $('tuthl'); if (!tut) { box.hidden = true; hl.hidden = true; return; }
  const st = tut.lesson.steps[tut.i];
  if (st.view) { if (st.view === 'career-brief') { if (screen !== 'brief') { screen = 'brief'; } ui.go('career'); render(); } else ui.go(st.view); }
  setTimeout(() => {
    if (!tut) return;
    const el = st.sel ? st.sel.split(',').map(x => document.querySelector(x.trim())).find(e => e && e.offsetParent) : null;
    box.innerHTML = `<small>${esc(tut.lesson.name)} · ${tut.i + 1} of ${tut.lesson.steps.length}</small><p>${K.withTerms(esc(st.text))}</p>
      <div class="btnrow">${tut.i ? '<button class="btn" id="tut-back">Back</button>' : ''}${st.wait ? '<span class="note">Do it to continue, or</span>' : ''}<button class="btn pri" id="tut-next">${tut.i === tut.lesson.steps.length - 1 ? 'Finish' : st.wait ? 'Skip step' : 'Next'}</button><button class="btn" id="tut-skip">Skip tutorial</button></div>`;
    box.hidden = false; wireTerms(box);
    if (el) { const r = el.getBoundingClientRect(); Object.assign(hl.style, { left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px' }); hl.hidden = false;
      const below = r.bottom + 200 < window.innerHeight; box.style.left = Math.min(window.innerWidth - 400, Math.max(10, r.left)) + 'px'; box.style.top = (below ? r.bottom + 14 : Math.max(10, r.top - box.offsetHeight - 14)) + 'px'; box.style.transform = ''; }
    else { hl.hidden = true; box.style.left = '50%'; box.style.top = '40%'; box.style.transform = 'translate(-50%,-50%)'; }
    $('tut-next').onclick = () => nextStep(); $('tut-skip').onclick = () => endTutorial(false);
    const b = $('tut-back'); if (b) b.onclick = () => { tut.i--; showStep(); };
    if (st.wait === 'click' && el) el.addEventListener('click', () => { if (tut && tut.lesson.steps[tut.i] === st) setTimeout(nextStep, 150); }, { once: true });
  }, st.view ? 350 : 30);
}
function nextStep() { if (!tut) return; if (tut.i >= tut.lesson.steps.length - 1) { endTutorial(true); return; } tut.i++; showStep(); }
function endTutorial(done) {
  if (done && tut && P()) { (P().tutorials ||= {})[tut.lesson.id] = new Date().toISOString(); saveCareer(); ui.flash(`Tutorial complete: ${tut.lesson.name}`); }
  tut = null; showStep(); if (inCareer() && app.view === 'career') render();
}
function tutEvent(kind) { if (!tut) return; const st = tut.lesson.steps[tut.i]; if (st.wait === kind) setTimeout(nextStep, 300); }
export const tutorialActive = () => !!tut;

// ---------- warning suggestions ----------
export function careerTick() {
  const c = app.career, s = S(); if (!inCareer() || !s || s.phase !== 'live' || !app.sim?.scenario?.career) return;
  const diff = K.diffOf(P()); if (diff === 'advanced' || P().noSuggest) { hideSugg(); return; }
  if (c.sugg) { const w = $('wsugg'); if (w.hidden && app.view === 'radar') showSugg(); return; }
  const t = Math.floor(app.sim.t / 60); if (t === c.lastCheck) return; c.lastCheck = t;
  const mine = app.sim.warnings.filter(w => w.manual && !w.remote && w.ownerOffice === s.office);
  const sg = K.warningSuggestion(app.sim, s.office, mine, c.dismissed || (c.dismissed = new Map()));
  if (!sg) return;
  c.sugg = sg; if (diff === 'beginner') { ui.setPlaying(false); ui.centerOn(sg.lon, sg.lat, 8.4); }
  showSugg();
}
function showSugg() {
  const c = app.career, sg = c.sugg, w = $('wsugg'); if (!sg) { w.hidden = true; return; }
  const name = sg.type === 'TOR' ? (sg.tag === 'observed' ? 'Tornado Warning (observed)' : 'Tornado Warning') : 'Severe Thunderstorm Warning';
  w.innerHTML = `<small>${sg.type === 'TOR' ? '🌪️' : '⛈️'} Warning suggestion · storm ${esc(sg.stormId)}</small><h3>${esc(name)}?</h3>
    <p>${K.withTerms(esc(`This storm shows ${sg.reasons.join(', ')}. It is moving ${sg.motion}.`))}</p>
    <p class="note" id="ws-details" hidden>Suggested: ${esc(name)} for ${sg.durMin} minutes, covering the storm and the area it reaches in that time (drawn dashed on the map).</p>
    <div class="btnrow"><button class="btn" id="ws-review">🔍 Review storm</button><button class="btn" id="ws-det">Details</button><button class="btn pri" id="ws-accept">✅ Issue it</button><button class="btn" id="ws-mod">✏️ Change</button><button class="btn" id="ws-ignore">Ignore</button></div>`;
  w.hidden = false; wireTerms(w);
  app.suggPoly = sg.poly;
  $('ws-review').onclick = () => { ui.centerOn(sg.lon, sg.lat, 9); ui.select?.({ kind: 'storm', id: sg.stormId }); };
  $('ws-det').onclick = () => { $('ws-details').hidden = false; ui.centerOn(sg.lon, sg.lat, 8.4); };
  $('ws-accept').onclick = () => {
    const ev = app.sim.addEvent({ kind: 'warning', type: sg.type, tag: sg.tag, poly: sg.poly, durMin: sg.durMin, desc: 'Issued from a suggestion.', stormId: sg.stormId, ownerOffice: S().office });
    sendWarning(ev); ui.flash(`${name} issued`); doneSugg();
  };
  $('ws-mod').onclick = () => { const cfg = { type: sg.type, tag: sg.tag, key: sg.tag || sg.type, durMin: sg.durMin, desc: '', stormId: sg.stormId }; doneSugg(); ui.startTool?.({ kind: 'warning', pts: sg.poly.slice(), cfg }); ui.flash('Click to add corners, drag the view, then press Enter to issue'); };
  $('ws-ignore').onclick = () => { c.dismissed.set(sg.key, app.sim.t); doneSugg(); };
}
function doneSugg() { const c = app.career; c.sugg = null; app.suggPoly = null; hideSugg(); }
function hideSugg() { const w = $('wsugg'); if (w) w.hidden = true; }
