// Radar color tables → 256-entry RGBA lookup tables.
function hex(h) { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function buildLUT(stops, min, max, n = 256) {
  const lut = new Uint8ClampedArray(n * 4); const s = stops.map(([v, c]) => [v, hex(c)]);
  for (let i = 0; i < n; i++) {
    const v = min + (max - min) * i / (n - 1);
    let j = 0; while (j < s.length - 2 && v > s[j + 1][0]) j++;
    const [v0, c0] = s[j], [v1, c1] = s[j + 1]; const t = Math.max(0, Math.min(1, (v - v0) / (v1 - v0 || 1)));
    for (let k = 0; k < 3; k++) lut[i * 4 + k] = c0[k] + (c1[k] - c0[k]) * t;
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

export const REF = {
  min: 5, max: 95, unit: 'dBZ', title: 'Reflectivity',
  stops: [[5, '#5cb4f0'], [10, '#3a7ae8'], [15, '#2c3fd0'], [18, '#36e85a'], [24, '#2cd24a'], [29, '#2aa630'], [33, '#1d7c22'],
    [36, '#f4f41c'], [40, '#e8d040'], [41, '#dcb070'], [46, '#ff9e1c'], [50, '#ff641a'], [52, '#ff2a1c'], [55, '#d62a1a'],
    [58, '#a8321c'], [61, '#8a2414'], [63, '#ff2cff'], [67, '#c32cf0'], [70, '#7d26d8'], [75, '#4a2cb0'], [80, '#2ae2f2'],
    [86, '#b4f8ff'], [90, '#ffffff'], [95, '#b8b8c0']],
  ticks: [10, 20, 30, 36, 41, 47, 52, 55, 60, 65, 70, 80, 90],
};
export const VEL = {
  min: -140, max: 140, unit: 'kt', title: 'Velocity',
  stops: [[-140, '#ff6eff'], [-110, '#9a2ef0'], [-90, '#3036ff'], [-70, '#2a8aff'], [-55, '#26e0ff'], [-40, '#1cff8a'], [-22, '#1fb24e'],
    [-8, '#2f6b44'], [0, '#4a4a4a'], [8, '#6c3236'], [22, '#a8142a'], [40, '#ff1c3a'], [58, '#ff6a8e'], [75, '#ffd2e2'],
    [95, '#ffb04c'], [115, '#ffe04a'], [140, '#fffbe0']],
  ticks: [-120, -87, -50, 0, 50, 87, 120],
};
export const CC = {
  min: 0.2, max: 1.05, unit: '%', title: 'Correl. Coef.',
  stops: [[0.2, '#08082e'], [0.45, '#121272'], [0.55, '#2828b8'], [0.62, '#4646d4'], [0.7, '#7e7eea'], [0.75, '#9a9af0'], [0.78, '#5aa45a'],
    [0.83, '#2ac82a'], [0.87, '#cfe02a'], [0.9, '#ffbe1a'], [0.93, '#ff7a1a'], [0.95, '#ff3a1a'], [0.97, '#c81a30'], [0.99, '#9a1a44'],
    [1.02, '#e0a0d8'], [1.05, '#ffffff']],
  ticks: [0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0],
};
for (const t of [REF, VEL, CC]) t.lut = buildLUT(t.stops, t.min, t.max);
export function lutIndex(t, v) { return Math.max(0, Math.min(255, Math.round((v - t.min) / (t.max - t.min) * 255))) * 4; }
export function cssColor(t, v) { const i = lutIndex(t, v), l = t.lut; return `rgb(${l[i]},${l[i + 1]},${l[i + 2]})`; }
