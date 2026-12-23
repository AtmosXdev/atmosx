// Scenario definitions: defaults, built-in presets, normalisation.
import { hashString, mulberry32 } from '../util/core.js';

// When the day's storms fire. Different every day (from the seed): usually early-to-mid afternoon,
// sometimes late morning, sometimes evening, and on some days a second round after dark (nocturnal storms).
export function stormTiming(sc) {
  const r = mulberry32(((sc.seed >>> 0) ^ 0x71e3a5) >>> 0);
  const [h, m] = String(sc.start || '09:00').split(':').map(Number); const startH = h + (m || 0) / 60, endH = startH + (+sc.durationH || 8);
  const qlcs = /QLCS/.test(sc.setup || '');
  const x = r(); let initH = x < 0.12 ? 10 + r() * 2 : x < 0.75 ? 12.5 + r() * 4 : x < 0.92 ? 16.5 + r() * 2.5 : 19 + r() * 2.5;
  if (qlcs) initH += 0.5 + r() * 1.5;
  initH = Math.max(startH + 0.4, Math.min(endH - 2.5, initH));
  const win = Math.max(2.5, Math.min(8, endH - initH - 1));
  const night = endH >= 21.5 && r() < (qlcs ? 0.55 : 0.38);          // a round of storms after dark
  const morning = startH <= 4 && r() < 0.3;                            // elevated morning storms (full-day seasons)
  return { startH, endH, initH, win, night, morning };
}
export const fmtHour = hr => { hr = ((hr % 24) + 24) % 24; let hh = Math.floor(hr); const mm = Math.round((hr - hh) * 60 / 15) * 15; if (mm === 60) hh = (hh + 1) % 24; const ap = hh >= 12 ? 'PM' : 'AM'; return `${hh % 12 || 12}:${String(mm % 60).padStart(2, '0')} ${ap}`; };

export const RISK_NAMES = ['None', 'Marginal', 'Slight', 'Enhanced', 'Moderate', 'High'];
export const RISK_COLORS = ['#888', '#7fc57f', '#f6f67f', '#e6c27f', '#e67f7f', '#ff7fff'];
export const RISK_TEXT = ['#aaa', '#5fbf6a', '#f0d35a', '#f0a050', '#ff4a4a', '#ff4dff'];
export const SETUPS = ['Discrete supercells', 'Dryline', 'Warm front / triple point', 'QLCS / derecho', 'Cold-season QLCS + embedded supercells'];
export const EXPERIENCE = ['Trainee', 'Forecaster', 'Senior', 'Veteran', 'Pattern Climatologist', 'Lead'];

export const REGIONS = [
  ['Texas Big Country', -100.2, 31.9], ['Texas Panhandle', -101.5, 35.0], ['Central Oklahoma', -97.6, 35.3],
  ['Southeast Oklahoma', -95.6, 34.2], ['Kansas', -98.4, 38.2], ['Nebraska', -98.5, 41.0], ['Iowa', -94.5, 41.6],
  ['Ark-La-Tex', -94.2, 32.9], ['Arkansas', -92.6, 34.9], ['Mississippi Delta', -90.4, 33.2], ['North Alabama', -86.9, 34.3],
  ['Tennessee Valley', -85.3, 35.4], ['Mid-South', -89.0, 35.8], ['Ohio Valley', -86.8, 38.3], ['Illinois', -89.2, 40.4],
  ['Upper Midwest', -93.8, 44.2], ['Dakotas', -98.6, 44.8], ['Georgia', -84.2, 33.0], ['Carolinas', -80.4, 35.2],
];

export function defaultForecaster(rng) {
  return { name: `Agent ${1 + Math.floor((rng ? rng() : Math.random()) * 12)}`, experience: 'Veteran', office: '' };
}

export const PRESETS = [
  { name: 'Apr 3, 2072 · West Texas High Risk', seed: 72043, date: '2072-04-03', start: '09:00', zone: 'Central', durationH: 15,
    region: { lon: -100.4, lat: 31.8 }, setup: 'Warm front / triple point', risk: 5, motion: { dir: 62, spd: 42 }, stormScale: 1 },
  { name: 'Oct 16, 2071 · Iowa Moderate', seed: 71016, date: '2071-10-16', start: '09:00', zone: 'Central', durationH: 15,
    region: { lon: -94.6, lat: 41.4 }, setup: 'Discrete supercells', risk: 4, motion: { dir: 55, spd: 46 }, stormScale: 1 },
  { name: 'Mar 18, 2072 · Ark-La-Tex Outbreak', seed: 72318, date: '2072-03-18', start: '09:00', zone: 'Central', durationH: 15,
    region: { lon: -94.0, lat: 32.9 }, setup: 'Dryline', risk: 4, motion: { dir: 52, spd: 40 }, stormScale: 1.15 },
  { name: 'Dec 21, 2071 · Tennessee Valley', seed: 71221, date: '2071-12-21', start: '09:00', zone: 'Eastern', durationH: 15,
    region: { lon: -85.3, lat: 35.3 }, setup: 'Cold-season QLCS + embedded supercells', risk: 3, motion: { dir: 60, spd: 50 }, stormScale: 1 },
  { name: 'Dec 22, 2071 · Southeast Oklahoma', seed: 71225, date: '2071-12-22', start: '09:00', zone: 'Central', durationH: 15,
    region: { lon: -95.7, lat: 34.1 }, setup: 'Discrete supercells', risk: 2, motion: { dir: 58, spd: 38 }, stormScale: 1 },
];

export function makeScenario(p = {}) {
  const base = PRESETS[0];
  const s = {
    version: 1,
    name: p.name || 'Untitled scenario',
    seed: Number.isFinite(+p.seed) ? (+p.seed >>> 0) : hashString(String(p.seed || Date.now())),
    date: p.date || base.date, start: p.start || '09:00', zone: p.zone || 'Central',
    durationH: +p.durationH || 15,
    region: { lon: +(p.region?.lon ?? base.region.lon), lat: +(p.region?.lat ?? base.region.lat) },
    setup: SETUPS.includes(p.setup) ? p.setup : 'Discrete supercells',
    risk: Math.max(1, Math.min(5, +p.risk || 3)),
    motion: { dir: +(p.motion?.dir ?? 60), spd: +(p.motion?.spd ?? 40) },
    stormScale: +p.stormScale || 1,
    outlook: p.outlook || null,           // null → auto-generated from seed
    forecaster: p.forecaster || null,
    events: Array.isArray(p.events) ? p.events : [],  // manual storms / warnings with sim time
    simTime: +p.simTime || 0,
    autoWarn: p.autoWarn !== false,
    background: p.background || 'auto',   // other weather: auto | none | scattered | rain | both
    savedAt: p.savedAt || null,
    season: p.season || null,
    carry: Array.isArray(p.carry) ? p.carry : null,   // season: storms still going at midnight, carried into this day
    career: p.career || null,           // Forecaster Career: { offices run by people, seed, year, d }           // set for Season mode days: { id, day }
  };
  return s;
}

export function cloneScenario(s) { return makeScenario(JSON.parse(JSON.stringify(s))); }
