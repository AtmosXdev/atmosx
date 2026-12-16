// Sound effects, made on the fly with the Web Audio API (no audio files).
// Every sound is a soft ping; each kind of alert has its own pitch, number of pings and direction.
import { app } from '../app/state.js';
import { prefs } from './storage.js';

export const soundCfg = { on: false, vol: 0.6, warnings: true, watches: true, ...(prefs.get().sound || {}) };
export function saveSound() { prefs.set({ sound: { ...soundCfg } }); if (master) master.gain.value = soundCfg.vol; }

let ctx = null, master = null;
function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = soundCfg.vol; master.connect(comp); comp.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
// browsers only allow sound after the user has clicked or pressed a key
export function initSound() {
  const unlock = () => { if (soundCfg.on) ensure(); };
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
}

// ---------- building blocks ----------
function tone(f, t0, dur, o = {}) {
  const c = ctx; const osc = c.createOscillator(), g = c.createGain();
  osc.type = o.type || 'sine'; osc.frequency.setValueAtTime(f, t0);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + (o.glide ?? dur));
  const a = o.attack ?? 0.01, r = o.release ?? Math.min(0.25, dur * 0.5), v = o.gain ?? 0.3;
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(v, t0 + a);
  g.gain.setValueAtTime(v, Math.max(t0 + a, t0 + dur - r)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = osc;
  if (o.lp) { const f2 = c.createBiquadFilter(); f2.type = 'lowpass'; f2.frequency.value = o.lp; node.connect(f2); node = f2; }
  node.connect(g); g.connect(o.dest || master); osc.start(t0); osc.stop(t0 + dur + 0.05);
}
// ---------- the sounds: all soft pings, told apart by pitch, count and direction ----------
// a soft bell-like ping: sine with a faint overtone and a gentle fade
function ping(f, t, o = {}) {
  const g = o.gain ?? 0.2, d = o.dur ?? 0.7;
  tone(f, t, d, { gain: g, attack: 0.012, release: d * 0.85 });
  tone(f * 2, t, d * 0.5, { gain: g * 0.12, attack: 0.012, release: d * 0.4 });
}
const seq = (t, notes, gap, o) => notes.forEach((f, i) => ping(f, t + i * gap, o));
// Most alerts are one ping, told apart by pitch and length (warnings ring short, watches ring long).
// Only the two most serious tornado alerts use more than one.
const SOUNDS = {
  emergency(t) { seq(t, [1319, 1760, 2093], 0.16, { gain: 0.25 }); },                    // 3 rising — tornado emergency
  pds(t) { seq(t, [1319, 1760], 0.2, { gain: 0.25 }); },                                  // 2 rising — PDS tornado warning
  tornado(t) { ping(1319, t, { gain: 0.26, dur: 0.9 }); ping(1976, t, { gain: 0.07, dur: 0.6 }); }, // high, bright
  upgrade(t) { ping(1568, t, { gain: 0.22, dur: 0.6 }); },                                // higher, short
  svr(t) { ping(1047, t, { gain: 0.22, dur: 0.8 }); },                                    // upper-middle
  ffw(t) { ping(880, t, { gain: 0.2, dur: 0.8 }); },                                      // middle
  smw(t) { ping(523, t, { gain: 0.24, dur: 1.1 }); },                                     // low
  sps(t) { ping(1760, t, { gain: 0.12, dur: 0.45 }); },                                   // very high, quiet
  toa(t) { ping(784, t, { gain: 0.22, dur: 1.4 }); ping(1175, t, { gain: 0.07, dur: 1.2 }); }, // long, with a soft chord
  sva(t) { ping(698, t, { gain: 0.2, dur: 1.4 }); },                                      // long, middle
  ffa(t) { ping(587, t, { gain: 0.2, dur: 1.4 }); },                                      // long, low
  md(t) { ping(2093, t, { gain: 0.08, dur: 0.35 }); },                                    // tiny, highest
};
const LEN = { tornado: 0.9, pds: 0.9, emergency: 1.0, upgrade: 0.6, svr: 0.8, ffw: 0.8, smw: 1.1, sps: 0.45, toa: 1.4, sva: 1.4, ffa: 1.4, md: 0.35 };
const PRI = { emergency: 10, pds: 9, tornado: 7, upgrade: 6, toa: 5, svr: 4, sva: 4, smw: 3, ffw: 3, ffa: 3, md: 2, sps: 1 };
const GROUP = { emergency: 'warnings', pds: 'warnings', tornado: 'warnings', upgrade: 'warnings', svr: 'warnings', smw: 'warnings', ffw: 'warnings', sps: 'warnings', toa: 'watches', sva: 'watches', ffa: 'watches', md: 'watches' };

export function play(name, ...args) {
  if (!soundCfg.on || !SOUNDS[name] || !ensure()) return;
  SOUNDS[name](ctx.currentTime + 0.03, ...args);
  if (window.__atmosxSounds) window.__atmosxSounds.push(name); // for testing
}

// render a list of sounds into one audio buffer (used to check levels and make previews)
export async function renderSounds(names, gap = 0.9) {
  const sr = 44100, total = names.reduce((a, n) => a + (LEN[n] || 3) + gap, 0.5);
  const off = new OfflineAudioContext(1, Math.ceil(sr * total), sr);
  const keep = [ctx, master]; ctx = off;
  const comp = off.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; master = off.createGain(); master.gain.value = 0.8; master.connect(comp); comp.connect(off.destination);
  let t = 0.25; for (const n of names) { SOUNDS[n](t, 0.9); t += (LEN[n] || 3) + gap; }
  const buf = await off.startRendering(); [ctx, master] = keep; return buf;
}

// which sound a log entry gets
function soundFor(l) {
  switch (l.kind) {
    case 'NEW': return { radar: 'tornado', observed: 'tornado', pds: 'pds', emergency: 'emergency', SVR: 'svr', FFW: 'ffw', SMW: 'smw', SPS: 'sps' }[l.ref.kind] || null;
    case 'EMERGENCY': return 'emergency';
    case 'PDS': return 'pds';
    case 'UPGRADE': return 'upgrade';
    case 'WATCH': return { TOA: 'toa', SVA: 'sva', FFA: 'ffa' }[l.ref.kind] || null;
    case 'MD': return 'md';
    default: return null;
  }
}

// ---------- called every frame from the HUD ----------
let logIdx = -1, lastSim = null, lastT = 0, busyUntil = 0, busyPri = 0;
export function updateSound(view) {
  const sim = app.sim; if (!sim) return;
  if (sim !== lastSim || logIdx > sim.logs.length || logIdx < 0) { lastSim = sim; logIdx = sim.logs.length; lastT = sim.t; return; }
  const jumped = sim.t - lastT > 900 || sim.t < lastT;     // skip, restart or loading: stay quiet
  lastT = sim.t;
  const fresh = sim.logs.slice(logIdx); logIdx = sim.logs.length;
  if (!soundCfg.on || !app.playing || jumped || !ctx) return;

  // the most important new event plays; a more important one can cut in over a minor one
  let best = null;
  for (const l of fresh) { const s = soundFor(l); if (s && soundCfg[GROUP[s]] !== false && (!best || PRI[s] > PRI[best])) best = s; }
  const now = performance.now();
  if (best && (now > busyUntil || PRI[best] > busyPri + 1)) { play(best); busyUntil = now + LEN[best] * 1000 + 250; busyPri = PRI[best]; }
}
