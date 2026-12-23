// Radar dashboard: corner panels, alert banner, legend, lightning legend, ticker, frame color.
import { app } from '../app/state.js';
import { fmtClock, fmtDate, fmtCountdown, fmtDur, compass, esc } from '../util/core.js';
import { RISK_NAMES, RISK_TEXT } from '../sim/scenario.js';
import { WTYPES, wkey } from '../sim/warnings.js';
import { WATCH_TYPES } from '../sim/watches.js';
import { updateSound } from './sound.js';
import { efFromWind, dmgEF, EF_COLORS, EF_LABEL } from '../sim/tornadoes.js';
import { describeLocation, nearTown } from '../geo/geodata.js';
import { REF, VEL, CC, cssColor } from '../radar/colortables.js';
import { structureCounts } from '../map/structures.js';
import { LIGHTNING_BINS, lightningStats } from '../sim/lightning.js';

const $ = id => document.getElementById(id);
const set = (id, v) => { const e = $(id); if (e.textContent !== v) e.textContent = v; };

export function initHud() {
  if ($('lt-bins')) $('lt-bins').innerHTML = LIGHTNING_BINS.slice().reverse().map(b => `<span><svg width="12" height="17" viewBox="-5 -7 10 14"><path d="M2 -7 L-3.2 0.8 L-0.2 0.8 L-2 7 L3.4 -1.2 L0.4 -1.2 Z" fill="${b.color}" stroke="#000" stroke-width=".8"/></svg>${b.label}</span>`).join('');
  drawLegend();
}

export function drawLegend() {
  const t = app.mode === 'VEL' ? VEL : app.mode === 'CC' ? CC : REF;
  const site = app.site;
  $('legend-title').innerHTML = `${esc(site?.id || 'Mosaic')}<br>${t === VEL ? 'Velocity' : t === CC ? 'Correl. Coef.' : 'Reflectivity'}<br>0.5°${t === VEL ? '  mph/kt' : ''}`;
  const c = $('legend-canvas'), ctx = c.getContext('2d'), dpr = 2;
  c.width = 60 * dpr; c.height = 330 * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, 60, 330);
  const x = 36, y0 = 6, h = 316, w = 18;
  for (let i = 0; i < h; i++) { const v = t.max - (t.max - t.min) * i / h; ctx.fillStyle = cssColor(t, v); ctx.fillRect(x, y0 + i, w, 1.2); }
  ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.strokeRect(x + .5, y0 + .5, w - 1, h - 1);
  ctx.font = '600 10px Inter, sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const v of t.ticks) {
    const y = y0 + (t.max - v) / (t.max - t.min) * h; ctx.lineWidth = 3; ctx.strokeStyle = '#000';
    const lab = t === CC ? String(Math.round(v * 100)) : t === VEL ? String(Math.round(v * 1.15078)) : String(v);
    ctx.strokeText(lab, x - 4, y); ctx.fillStyle = '#fff'; ctx.fillText(lab, x - 4, y);
    if (t === VEL && Math.abs(v) >= 80) { ctx.font = '600 8.5px Inter'; ctx.strokeText(v + ' kt', x - 4, y + 10); ctx.fillText(v + ' kt', x - 4, y + 10); ctx.font = '600 10px Inter, sans-serif'; }
  }
  set('legend-unit', t === CC ? '%' : t === VEL ? 'mph' : 'dBZ');
}

let lastAccent = '';
export function updateHud(view) {
  const sim = app.sim; if (!sim) return;
  const c = sim.counts(); const r = app.hudRisk ? app.hudRisk() : sim.risk(); const f = sim.focus(); const z = app.zone;
  // risk panel
  set('risk-name', (app.hudRisk ? 'YOUR OUTLOOK: ' : '') + (RISK_NAMES[r] || 'No').toUpperCase() + ' RISK'); $('hud-risk').style.setProperty('--risk', RISK_TEXT[r]);
  const ra = `<span><b>${c.TOR}</b>TOR</span><span><b>${c.PDS}</b>PDS</span><span><b>${c.TORE}</b>TOR-E</span><span><b>${c.SVR}</b>SVR</span>`; if ($('risk-active').dataset.h !== ra) { $('risk-active').innerHTML = ra; $('risk-active').dataset.h = ra; }
  set('risk-obs', `Observed:  ${c.ground} on the ground`);
  const ls = lightningStats(sim);
  const wa = (sim.watches || []).filter(w => w.status === 'active'), nm = (sim.mds || []).filter(m => m.status === 'active').length;
  const wtxt = wa.length || nm ? `Watches: ${['TOA', 'SVA', 'FFA'].map(k => { const l = wa.filter(w => w.kind === k); return l.length ? `${k === 'TOA' ? 'TOR' : k === 'SVA' ? 'SVR' : 'Flood'} ${k === 'FFA' ? l.length : l.map(w => w.num).join(', ')}` : ''; }).filter(Boolean).join(' · ') || 'none'}${nm ? ` · MDs ${nm}` : ''} · ` : '';
  set('risk-sub', `${wtxt}FFW ${c.FFW} · SPS ${c.SPS}${c.SMW ? ` · SMW ${c.SMW}` : ''} · ${ls.cg5} CG strikes / 5 min · ${c.total} tornado${c.total === 1 ? '' : 'es'} so far`);
  // accent + frame
  const accent = f ? WTYPES[wkey(f.warning)].color : '#6b7682';
  if (accent !== lastAccent) { document.documentElement.style.setProperty('--accent', accent); lastAccent = accent; }
  $('frame').style.borderColor = f && f.warning.type === 'TOR' ? accent : 'transparent';
  // focus panel
  const site = app.site;
  set('f-radar', site ? `${site.id} · ${site.name}` : 'Radar mosaic');
  if (f) {
    const tor = f.tornado, s = f.storm; const pos = tor || s;
    const loc = pos ? (view.zoom > 9.4 ? describeLocation(pos.lon, pos.lat) : nearTown(pos.lon, pos.lat)) : f.warning.loc;
    set('f-loc', loc); set('f-office', `${f.warning.office.id} office · Agent ${f.warning.agent}`);
    const ft = $('f-type'); set('f-type', WTYPES[wkey(f.warning)].name); ft.style.color = accent === '#ff2a2a' ? '#ff6a6a' : accent;
  } else { set('f-loc', 'No active warnings'); set('f-office', `${sim.activeWarnings().length} statements active`); set('f-type', ''); }
  // alert banner
  const al = $('hud-alert'), dm = $('hud-dmg');
  const tor = f?.tornado || sim.activeTornadoes().sort((a, b) => b.wind - a.wind)[0];
  if (tor) {
    const ef = efFromWind(tor.wind), de = Math.max(0, efFromWind(tor.maxWind * tor.dmgFactor));
    al.hidden = false;
    if (ef >= 4) { set('alert-h', 'VIOLENT TORNADO ON THE GROUND'); $('alert-h').style.color = '#ff4a4a'; set('alert-s', `EF${de} damage  ·  winds about ${tor.wind} mph`); $('alert-s').style.color = '#fff'; al.style.borderLeftColor = '#ff2a2a'; }
    else { set('alert-h', `Tornado near ${tor.town}`); $('alert-h').style.color = '#fff'; set('alert-s', `Winds about ${tor.wind} mph${ef >= 0 ? ` (EF${ef} strength)` : ''}  ·  EF${de} damage`); $('alert-s').style.color = '#ff5a4a'; al.style.borderLeftColor = ef >= 2 ? '#ff8c1a' : '#e6e619'; }
    dm.hidden = view.zoom < 9.2;
    if (!dm.hidden) {
      const now = efFromWind(tor.wind * tor.dmgFactor), col = now >= 0 ? EF_COLORS[now] : '#cfd6e0';
      const towns = Object.entries(tor.towns || {});
      const sc = structureCounts(tor.id);
      const chips = Array.from({ length: de + 1 }, (_, i) => `<i style="background:${EF_COLORS[i]}">EF${i}</i>`).join('');
      dm.innerHTML = `<div class="dn"><b style="color:${col}">${now >= 0 ? 'EF' + now + ' damage now' : 'Weak tornado'}</b><em>${tor.wind} mph</em></div>
        <div class="dr">${tor.inTown ? 'In ' + esc(tor.inTown) : 'Open country'} · ${tor.width.toLocaleString()} yd wide · ${tor.pathMi.toFixed(1)} mi so far · moving ${compass(tor.dir)} ${Math.round(tor.spd)} mph</div>
        <div class="dr">Towns hit: ${towns.length ? towns.map(([n, e]) => `<b style="color:${EF_COLORS[e]}">${esc(n.split(',')[0])} EF${e}</b>`).join(' ') : '<span class="dim">none yet</span>'}</div>
        <div class="dr dim">${sc.hit ? `${sc.hit.toLocaleString()} mapped buildings hit · ${sc.destroyed.toLocaleString()} destroyed · ${sc.roads} roads crossed` : `${tor.buildings.toLocaleString()} buildings hit · ${tor.destroyed.toLocaleString()} destroyed`}</div>
        <div class="chips"><span>Damage</span>${chips}</div>`;
    }
  } else if (f && f.warning.type === 'TOR') {
    al.hidden = false; dm.hidden = true; al.style.borderLeftColor = '#ff2a2a';
    set('alert-h', 'TORNADO WARNING'); $('alert-h').style.color = '#ff5a5a';
    set('alert-s', `Radar-indicated rotation near ${f.storm ? nearTown(f.storm.lon, f.storm.lat) : f.warning.loc}${f.storm ? ` · moving ${compass(f.storm.dir)} ${Math.round(f.storm.spd)} mph` : ''}`); $('alert-s').style.color = '#fff';
  } else { al.hidden = true; dm.hidden = true; }
  // time panels
  const ts = $('t-speed'); const tsv = app.playing ? `Simulation speed: ${app.speed}× real time` : sim.done ? 'Storm day over · press Restart' : '❚❚ Paused · click here to play';
  if (ts.textContent !== tsv) { ts.textContent = tsv; ts.className = app.playing ? '' : 'paused'; }
  set('t-clock', `${fmtClock(sim.utc(), z)}  ·  ${fmtDate(sim.utc(), z)}`);
  if (app.scanUtc) set('scan-time', `Scan ${fmtClock(app.scanUtc, z)}`);
  const left = sim.endT - sim.t;
  set('e-line', `${sim.done ? 'Day over' : 'Day ends in ' + fmtDur(left)}  ·  Warning expires in`);
  const ec = $('e-count'); set('e-count', f ? fmtCountdown(f.warning.expires - sim.t) : '--:--');
  ec.style.color = f ? (wkey(f.warning) === 'emergency' ? '#ffffff' : wkey(f.warning) === 'SVR' ? '#ffd35a' : '#ff7a7a') : '#777';
  updateTicker();
  updateSound(view);
}

// ---- ticker ----
const CHIP = {
  NEW: ['NEW', null], PDS: ['PDS', '#ff4fc8'], EMERGENCY: ['EMERGENCY', '#b14dff'], UPGRADE: ['UPGRADE', '#ff2a2a'], VIOLENT: ['VIOLENT', '#ff4a4a'],
  TOUCHDOWN: ['TORNADO', '#ff8c1a'], WATCH: ['WATCH', '#c4121f'], MD: ['MESO DISC', '#b48cff'], CHASER: ['CHASER', '#3a7bff'], LIFTED: ['LIFTED', '#5d6670'], STORM: ['STORM', '#5d6670'],
};
const PRI = { WATCH: 5, MD: 4, EMERGENCY: 9, VIOLENT: 8, PDS: 7, UPGRADE: 6, TOUCHDOWN: 6, NEW: 4, CHASER: 5, LIFTED: 3, STORM: 2 };
let tkIndex = 0, queue = [], shownAt = 0, current = null;
export function resetTicker() { tkIndex = app.sim ? app.sim.logs.length : 0; queue = []; current = null; shownAt = 0; setTicker('READY', '#3a7bff', 'Scenario loaded. Press play to begin.'); }
function setTicker(label, color, text) { set('tk-chip', label); $('tk-chip').style.background = color; set('tk-text', text); }
function updateTicker() {
  const sim = app.sim; const logs = sim.logs;
  if (tkIndex > logs.length) tkIndex = 0;
  for (; tkIndex < logs.length; tkIndex++) {
    const l = logs[tkIndex]; if (!CHIP[l.kind] || l.kind === 'CHASER') continue;
    if (l.kind === 'NEW' && (l.ref.kind === 'SPS' || l.ref.kind === 'FFW' || l.ref.kind === 'SMW') && queue.length > 2) continue;
    queue.push(l);
  }
  if (queue.length > 6) { queue.sort((a, b) => PRI[b.kind] - PRI[a.kind] || b.n - a.n); queue = queue.slice(0, 6).sort((a, b) => a.n - b.n); }
  const now = performance.now();
  if (queue.length && (!current || now - shownAt > 5500)) {
    // drop stale "on the ground" items for tornadoes that have already lifted
    while (queue.length && ['VIOLENT', 'TOUCHDOWN', 'CHASER'].includes(queue[0].kind) && queue[0].ref.tornado && !sim.tornadoById.get(queue[0].ref.tornado)?.active) queue.shift();
    if (!queue.length) return;
    current = queue.shift(); shownAt = now;
    let [label, color] = CHIP[current.kind];
    if (current.kind === 'NEW') color = current.ref.kind ? (WTYPES[current.ref.kind]?.color || '#ff2a2a') : '#ff2a2a';
    if (current.kind === 'WATCH') color = WATCH_TYPES[current.ref.kind]?.color || color;
    const dark = (current.kind === 'NEW' && ['SVR', 'SPS', 'FFW', 'SMW'].includes(current.ref.kind)) || current.kind === 'MD' || (current.kind === 'WATCH' && current.ref.kind === 'SVA');
    setTicker(label, color, `${current.text}`); $('tk-chip').style.color = dark ? '#111' : '#fff';
    $('ticker').dataset.ref = JSON.stringify(current.ref);
  } else if (!queue.length && current && now - shownAt > 9000) {
    const v = sim.activeTornadoes().filter(t => t.wind >= 166).sort((a, b) => b.wind - a.wind)[0];
    if (v) { setTicker('VIOLENT', '#ff4a4a', `Violent tornado on the ground · EF${Math.max(0, efFromWind(v.maxWind * v.dmgFactor))} damage, winds about ${v.wind} mph · near ${v.town}`); $('tk-chip').style.color = '#fff'; $('ticker').dataset.ref = JSON.stringify({ tornado: v.id }); }
  }
}
