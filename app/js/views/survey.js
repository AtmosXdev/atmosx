// Damage survey card for a finished tornado.
import { app } from '../app/state.js';
import { esc, fmtClock, fmtDate, miPerDegLon } from '../util/core.js';
import { EF_COLORS, EF_LABEL, efFromWind } from '../sim/tornadoes.js';

const $ = id => document.getElementById(id);
const efBg = e => EF_COLORS[Math.max(0, e)];

export function openSurvey(t) {
  if (!t) return; const sim = app.sim; const z = app.zone;
  const s = t.survey || { ef: efFromWind(t.maxWind * t.dmgFactor), peakWind: t.maxWind, pathMi: +t.pathMi.toFixed(1), widest: t.maxWidth, damaged: t.buildings, destroyed: t.destroyed, cost: 0, power: 0, indicators: [], notes: ['Survey pending: tornado still on the ground.'], start: t.start, end: sim.t, ratedBy: '—' };
  const el = $('survey'); el.hidden = false;
  const money = s.cost >= 1e6 ? `$${(s.cost / 1e6).toFixed(1)} million` : `$${Math.round(s.cost / 1000)}k`;
  el.innerHTML = `<div class="sv" role="dialog" aria-label="Damage survey">
    <div style="display:flex;justify-content:space-between;align-items:start"><div><small>TempestX • Simulated Weather</small><h1>Damage survey</h1></div><button class="btn" id="sv-close">Close</button></div>
    <div class="hd"><span class="ef" style="background:${efBg(s.ef)}">${EF_LABEL(s.ef)}</span><div><h2>The ${esc(t.town.split(',')[0])} tornado</h2><small>${t.id} · ${fmtDate(sim.utc(t.start), z)} · survey findings (simulated)</small></div></div>
    <div class="grid"><div class="box"><canvas id="sv-canvas"></canvas></div>
    <div class="box"><div class="stats">
      <span>Peak winds</span><b>${s.peakWind} mph</b><span>Path</span><b>${s.pathMi} mi</b>
      <span>Widest</span><b>${s.widest.toLocaleString()} yd</b><span>On the ground</span><b>${fmtClock(sim.utc(s.start), z).replace(/ [A-Z]{3}$/, '')}–${fmtClock(sim.utc(s.end), z)}</b>
      <span>Damaged</span><b>${s.damaged} structures</b><span>Destroyed</span><b>${s.destroyed} structures</b>
      <span>Cost</span><b>${money}</b><span>Power</span><b>${s.power} customers out</b>
      <span>Rated by</span><b>${esc(s.ratedBy)}</b><span>Warning</span><b>${t.warningId || 'unwarned'}</b></div>
      <h3 style="font-weight:500;color:#aaa;margin:14px 0 4px">Damage indicators</h3>
      ${s.indicators.map(d => `<div class="di"><i style="background:${efBg(d.ef)}">EF${d.ef}</i>${esc(d.text)}</div>`).join('') || '<p class="note">None recorded.</p>'}
      <h3 style="font-weight:500;color:#aaa;margin:14px 0 4px">Notable</h3><ul>${s.notes.map(n => `<li>${esc(n)}</li>`).join('') || '<li>No notable damage.</li>'}</ul></div></div>
    <p class="note" style="margin-top:10px">Path coloured by the damage done along it · ● start ■ end · all data simulated</p></div>`;
  $('sv-close').onclick = closeSurvey;
  el.onclick = e => { if (e.target === el) closeSurvey(); };
  requestAnimationFrame(() => drawPath($('sv-canvas'), t));
}
export function closeSurvey() { $('survey').hidden = true; }

function drawPath(c, t) {
  const r = c.getBoundingClientRect(), dpr = 2; c.width = r.width * dpr; c.height = r.height * dpr;
  const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#121518'; ctx.fillRect(0, 0, r.width, r.height);
  const lat0 = t.track[0][1], mpl = miPerDegLon(lat0);
  const pts = t.track.map(p => [(p[0] - t.track[0][0]) * mpl, (p[1] - lat0) * 69.05, p[3] * t.dmgFactor, p[4]]);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const span = Math.max(x1 - x0, y1 - y0, 2); const sc = Math.min(r.width, r.height) * 0.78 / span;
  const cx = r.width / 2 - (x0 + x1) / 2 * sc, cy = r.height / 2 + (y0 + y1) / 2 * sc;
  const P = p => [cx + p[0] * sc, cy - p[1] * sc];
  ctx.lineCap = 'round';
  for (let pass = 0; pass < 2; pass++) for (let i = 1; i < pts.length; i++) {
    const e = Math.max(0, efFromWind(pts[i][2])); ctx.strokeStyle = EF_COLORS[e];
    ctx.lineWidth = Math.max(3, pts[i][3] / 1760 * sc * 1.4) * (pass ? 0.55 : 1.4); ctx.globalAlpha = pass ? 1 : 0.35;
    ctx.beginPath(); ctx.moveTo(...P(pts[i - 1])); ctx.lineTo(...P(pts[i])); ctx.stroke();
  }
  ctx.globalAlpha = 1; const [sx, sy] = P(pts[0]), [ex, ey] = P(pts.at(-1));
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(sx, sy, 5, 0, 7); ctx.fill(); ctx.fillRect(ex - 5, ey - 5, 10, 10);
  // scale bar
  const nice = [0.5, 1, 2, 5, 10, 20, 50].find(v => v * sc > 60) || 50;
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(20, r.height - 20); ctx.lineTo(20 + nice * sc, r.height - 20); ctx.stroke();
  ctx.fillStyle = '#ddd'; ctx.font = '11px Inter'; ctx.fillText(`${nice} mi`, 20, r.height - 28);
}
