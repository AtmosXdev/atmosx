// Shared utilities: seeded RNG, noise, geo math, time formatting, event bus.

export function mulberry32(seed) {
  let a = seed >>> 0;
  const f = () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.range = (a, b) => a + (b - a) * f();
  f.int = (a, b) => Math.floor(a + (b - a + 1) * f());
  f.pick = arr => arr[Math.floor(f() * arr.length)];
  f.normal = () => { let u = 0, v = 0; while (!u) u = f(); while (!v) v = f(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  f.state = () => a; f.setState = s => { a = s; };
  return f;
}

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Fast deterministic 2D value noise (lattice hash + smoothstep)
function hash2(ix, iy, s) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(s, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function vnoise(x, y, s = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, s), b = hash2(ix + 1, iy, s), c = hash2(ix, iy + 1, s), d = hash2(ix + 1, iy + 1, s);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
export function fbm(x, y, s = 0, oct = 3) {
  let v = 0, amp = 0.5, f = 1, n = 0;
  for (let i = 0; i < oct; i++) { v += amp * vnoise(x * f, y * f, s + i * 31); n += amp; amp *= 0.5; f *= 2.03; }
  return v / n;
}
export const cellHash = (ix, iy, s) => hash2(ix, iy, s);

// ---- Geo ----
export const DEG = Math.PI / 180;
export const MI_PER_DEG_LAT = 69.05;
export function miPerDegLon(lat) { return 69.17 * Math.cos(lat * DEG); }

// Local flat-earth offset in miles from (lon0,lat0)
export function toMiles(lon, lat, lon0, lat0) {
  return [(lon - lon0) * miPerDegLon(lat0), (lat - lat0) * MI_PER_DEG_LAT];
}
export function offsetMiles(lon, lat, dxMi, dyMi) {
  return [lon + dxMi / miPerDegLon(lat), lat + dyMi / MI_PER_DEG_LAT];
}
export function distMi(lon1, lat1, lon2, lat2) {
  const [dx, dy] = toMiles(lon2, lat2, lon1, lat1);
  return Math.hypot(dx, dy);
}
// Bearing (degrees, meteorological "towards": 0=N, 90=E) from p1 to p2
export function bearing(lon1, lat1, lon2, lat2) {
  const [dx, dy] = toMiles(lon2, lat2, lon1, lat1);
  return (Math.atan2(dx, dy) / DEG + 360) % 360;
}
const COMPASS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
export function compass(deg) { return COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]; }

export function pointInPoly(lon, lat, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function polyBBox(poly) {
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  for (const [x, y] of poly) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
  return [a, b, c, d];
}
export function polyCentroid(poly) {
  let x = 0, y = 0; for (const p of poly) { x += p[0]; y += p[1]; } return [x / poly.length, y / poly.length];
}

// Chaikin smoothing for closed rings
export function chaikin(ring, iter = 3) {
  let pts = ring;
  for (let k = 0; k < iter; k++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      out.push([0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]], [0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]]);
    }
    pts = out;
  }
  return pts;
}

// ---- Time ----
export const ZONES = {
  Eastern: { std: -5, abbr: ['EST', 'EDT'] },
  Central: { std: -6, abbr: ['CST', 'CDT'] },
  Mountain: { std: -7, abbr: ['MST', 'MDT'] },
  Pacific: { std: -8, abbr: ['PST', 'PDT'] },
};
function nthSunday(y, m, n) { const d = new Date(Date.UTC(y, m, 1)); const first = (7 - d.getUTCDay()) % 7; return 1 + first + 7 * (n - 1); }
export function isDST(utcMs, zone) {
  const d = new Date(utcMs + ZONES[zone].std * 3600e3);
  const y = d.getUTCFullYear();
  const start = Date.UTC(y, 2, nthSunday(y, 2, 2), 2) - ZONES[zone].std * 3600e3;
  const end = Date.UTC(y, 10, nthSunday(y, 10, 1), 2) - (ZONES[zone].std + 1) * 3600e3;
  return utcMs >= start && utcMs < end;
}
export function localParts(utcMs, zone) {
  const dst = isDST(utcMs, zone);
  const off = ZONES[zone].std + (dst ? 1 : 0);
  const d = new Date(utcMs + off * 3600e3);
  return { d, abbr: ZONES[zone].abbr[dst ? 1 : 0], off };
}
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export function fmtClock(utcMs, zone, secs = false) {
  const { d, abbr } = localParts(utcMs, zone);
  let h = d.getUTCHours(); const m = d.getUTCMinutes(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  const s = secs ? ':' + String(d.getUTCSeconds()).padStart(2, '0') : '';
  return `${h}:${String(m).padStart(2, '0')}${s} ${ap} ${abbr}`;
}
export function fmtDate(utcMs, zone) {
  const { d } = localParts(utcMs, zone);
  return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
export function fmtCountdown(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
export function fmtDur(sec) {
  const tot = Math.round(sec / 60), h = Math.floor(tot / 60), m = tot % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
// Convert local date+time strings in a zone to UTC ms
export function localToUtc(dateStr, timeStr, zone) {
  const [y, mo, da] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  let guess = Date.UTC(y, mo - 1, da, h, mi) - ZONES[zone].std * 3600e3;
  if (isDST(guess - 3600e3, zone)) guess -= 3600e3;
  return guess;
}
export function utcToLocalInputs(utcMs, zone) {
  const { d } = localParts(utcMs, zone);
  const p = n => String(n).padStart(2, '0');
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

// ---- Misc ----
export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const lerp = (a, b, t) => a + (b - a) * t;
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Bus {
  constructor() { this.h = {}; }
  on(e, f) { (this.h[e] ||= []).push(f); return () => this.h[e] = this.h[e].filter(x => x !== f); }
  emit(e, ...a) { (this.h[e] || []).forEach(f => f(...a)); }
}

export function uid(prefix, n) { return `${prefix}${String(n).padStart(3, '0')}`; }
