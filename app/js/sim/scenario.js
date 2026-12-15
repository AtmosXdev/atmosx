// Scenario definitions: defaults, built-in presets, normalisation.
import { hashString } from '../util/core.js';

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
  { name: 'Apr 3, 2072 · West Texas High Risk', seed: 72043, date: '2072-04-03', start: '13:00', zone: 'Central', durationH: 8,
    region: { lon: -100.4, lat: 31.8 }, setup: 'Warm front / triple point', risk: 5, motion: { dir: 62, spd: 42 }, stormScale: 1 },
  { name: 'Oct 16, 2071 · Iowa Moderate', seed: 71016, date: '2071-10-16', start: '12:30', zone: 'Central', durationH: 7,
    region: { lon: -94.6, lat: 41.4 }, setup: 'Discrete supercells', risk: 4, motion: { dir: 55, spd: 46 }, stormScale: 1 },
  { name: 'Mar 18, 2072 · Ark-La-Tex Outbreak', seed: 72318, date: '2072-03-18', start: '11:30', zone: 'Central', durationH: 8,
    region: { lon: -94.0, lat: 32.9 }, setup: 'Dryline', risk: 4, motion: { dir: 52, spd: 40 }, stormScale: 1.15 },
  { name: 'Dec 21, 2071 · Tennessee Valley', seed: 71221, date: '2071-12-21', start: '12:00', zone: 'Eastern', durationH: 7,
    region: { lon: -85.3, lat: 35.3 }, setup: 'Cold-season QLCS + embedded supercells', risk: 3, motion: { dir: 60, spd: 50 }, stormScale: 1 },
  { name: 'Dec 22, 2071 · Southeast Oklahoma', seed: 71225, date: '2071-12-22', start: '10:30', zone: 'Central', durationH: 6,
    region: { lon: -95.7, lat: 34.1 }, setup: 'Discrete supercells', risk: 2, motion: { dir: 58, spd: 38 }, stormScale: 1 },
];

export function makeScenario(p = {}) {
  const base = PRESETS[0];
  const s = {
    version: 1,
    name: p.name || 'Untitled scenario',
    seed: Number.isFinite(+p.seed) ? (+p.seed >>> 0) : hashString(String(p.seed || Date.now())),
    date: p.date || base.date, start: p.start || '13:00', zone: p.zone || 'Central',
    durationH: +p.durationH || 8,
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
  };
  return s;
}

export function cloneScenario(s) { return makeScenario(JSON.parse(JSON.stringify(s))); }
