// Loads basemap + county data and provides spatial lookups.
import { CITIES, RADARS, OFFICES } from '../data/places.js';
import { distMi, bearing, compass, pointInPoly, polyBBox } from '../util/core.js';

const CA_PROV = new Set(['ON', 'QC', 'BC', 'AB', 'MB', 'SK', 'NS', 'NB', 'PE', 'NL', 'YT', 'NT', 'NU']);
export const GEO = {
  ready: false,
  nation: [], states: [], intl: [], prov: [], counties: [], countyList: [], stateLabels: [],
  cities: CITIES.map(([name, st, lon, lat, tier]) => ({ name, st, lon, lat, tier, ca: CA_PROV.has(st) })),
  radars: RADARS.map(([id, name, lon, lat]) => ({ id, name, lon, lat })),
  offices: OFFICES.map(([id, name, lon, lat]) => ({ id, name, lon, lat })),
};

function decode(arr, q) {
  const n = arr.length / 2, xs = new Float32Array(n), ys = new Float32Array(n);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < n; i++) {
    const x = arr[2 * i] / q, y = arr[2 * i + 1] / q; xs[i] = x; ys[i] = y;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { xs, ys, bbox: [x0, y0, x1, y1] };
}

// The standalone single-file build embeds its data in window.TE_INLINE
const INLINE = (typeof window !== 'undefined' && window.TE_INLINE) || null;
async function fetchJson(url, onProgress) {
  if (INLINE && INLINE[url]) return INLINE[url];
  const res = await fetch(url);
  if (!res.body || !res.body.getReader) return res.json();
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onProgress?.(got); }
  const all = new Uint8Array(got); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  return JSON.parse(new TextDecoder().decode(all));
}

// Satellite basemap (NASA Blue Marble, pre-projected to Web Mercator). Loads in the background.
export function loadSatellite() {
  return Promise.all([fetchJson('data/satellite.json'), new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = INLINE?.['data/satellite.jpg'] || 'data/satellite.jpg'; })])
    .then(([meta, img]) => { GEO.sat = { meta, img }; return GEO.sat; })
    .catch(() => null);
}

export async function loadGeo(onProgress) {
  let a = 0, b = 0;
  const [bm, co, wa, cp] = await Promise.all([
    fetchJson('data/basemap.json', n => { a = n; onProgress?.(a + b); }),
    fetchJson('data/counties.json', n => { b = n; onProgress?.(a + b); }),
    fetchJson('data/water.json').catch(() => null),
    fetchJson('data/countypoly.json').catch(() => null),
  ]);
  if (wa) setWater(wa);
  GEO.nation = bm.nation.map(r => decode(r, bm.q));
  GEO.states = bm.states.map(r => decode(r, bm.q));
  GEO.counties = bm.counties.map(r => decode(r, bm.q));
  GEO.intl = (bm.intl || []).map(r => decode(r, bm.q));
  GEO.prov = (bm.prov || []).map(r => decode(r, bm.q));
  GEO.countyList = co.counties.map(([name, st, lon, lat]) => ({ name, st, lon, lat }));
  GEO.stateLabels = co.stateLabels.map(([st, lon, lat]) => ({ st, lon, lat }));
  if (cp) setCountyPolys(cp);
  GEO.ready = true;
}

// Land/water mask (ocean, Gulf, Great Lakes, Lake Okeechobee) on a 0.04° grid, used for marine warnings
let WATER = null;
export function setWater(w) {
  const bin = typeof atob === 'function' ? atob(w.b64) : Buffer.from(w.b64, 'base64').toString('binary');
  const bits = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bits[i] = bin.charCodeAt(i);
  WATER = { ...w, bits };
}
export function isWater(lon, lat) {
  if (!WATER) return false;
  const j = Math.floor((lon - WATER.x0) / WATER.s), i = Math.floor((lat - WATER.y0) / WATER.s);
  if (i < 0 || j < 0 || i >= WATER.ny || j >= WATER.nx) return false;
  const k = i * WATER.nx + j; return ((WATER.bits[k >> 3] >> (7 - (k & 7))) & 1) === 1;
}

// County outlines (index-aligned with GEO.countyList): for watches and county-based flood warnings
export function setCountyPolys(d) {
  const q = d.q;
  d.c.forEach((rings, i) => {
    const c = GEO.countyList[i]; if (!c) return;
    c.rings = rings.map(r => { const pts = []; let x = 0, y = 0; for (let k = 0; k < r.length; k += 2) { x += r[k]; y += r[k + 1]; pts.push([x / q, y / q]); } return pts; });
    const all = c.rings.flat(); c.bb = polyBBox(all);
    c.idx = i;
  });
  GEO.countyPolys = true;
}
export function countyAt(lon, lat) {
  if (!GEO.countyPolys) return null;
  let best = null, bd = 1e9;
  for (const c of GEO.countyList) {
    if (!c.bb || lon < c.bb[0] || lon > c.bb[2] || lat < c.bb[1] || lat > c.bb[3]) continue;
    if (c.rings.some(r => pointInPoly(lon, lat, r))) return c;
  }
  for (const c of GEO.countyList) { const d = (c.lon - lon) ** 2 + (c.lat - lat) ** 2; if (d < bd) { bd = d; best = c; } } // offshore: nearest county
  return bd < 0.5 ? best : null;
}
// largest ring of a county (its main outline)
export const countyRing = c => c.rings ? c.rings.reduce((a, b) => b.length > a.length ? b : a) : null;

// name of the body of water at a point (for marine warnings)
const WATERS = [['Lake Okeechobee', -81.15, 26.6, -80.55, 27.25], ['Lake Superior', -92.3, 46.3, -84.3, 49.1], ['Lake Michigan', -88.1, 41.6, -84.7, 46.1],
  ['Lake Huron', -84.8, 43.0, -79.6, 46.4], ['Lake Erie', -83.6, 41.3, -78.8, 42.95], ['Lake Ontario', -79.9, 43.15, -76.0, 44.3], ['Chesapeake Bay', -77.4, 36.9, -75.9, 39.6]];
export function waterName(lon, lat) {
  for (const [n, a, b, c, d] of WATERS) if (lon >= a && lon <= c && lat >= b && lat <= d) return n;
  if (lon < -115) return 'Pacific Ocean';
  return lat < 31 && lon < -81 ? 'Gulf of America' : 'Atlantic Ocean';
}

export function nearestCity(lon, lat, maxTier = 3, maxMi = 1e9, allowCa = false) {
  let best = null, bd = maxMi;
  for (const c of GEO.cities) {
    if (c.tier > maxTier || (c.ca && !allowCa)) continue;
    const d = distMi(lon, lat, c.lon, c.lat);
    if (d < bd) { bd = d; best = c; }
  }
  return best ? { city: best, dist: bd } : null;
}

// "7.0 mi WSW of Holly Lake Ranch, TX" style
export function describeLocation(lon, lat) {
  const n = nearestCity(lon, lat, 3);
  if (!n) return 'open country';
  const { city, dist } = n;
  if (dist < 1.5) return `${city.name}, ${city.st}`;
  return `${dist.toFixed(1)} mi ${compass(bearing(city.lon, city.lat, lon, lat))} of ${city.name}, ${city.st}`;
}
export function nearTown(lon, lat) {
  const n = nearestCity(lon, lat, 3);
  return n ? `${n.city.name}, ${n.city.st}` : 'open country';
}

export function nearestRadar(lon, lat) {
  let best = GEO.radars[0], bd = 1e9;
  for (const r of GEO.radars) { const d = distMi(lon, lat, r.lon, r.lat); if (d < bd) { bd = d; best = r; } }
  return best;
}
export function nearestOffice(lon, lat) {
  let best = GEO.offices[0], bd = 1e9;
  for (const r of GEO.offices) { const d = distMi(lon, lat, r.lon, r.lat); if (d < bd) { bd = d; best = r; } }
  return best;
}

export function countiesInPoly(poly) {
  const [x0, y0, x1, y1] = polyBBox(poly);
  const out = [];
  for (const c of GEO.countyList) {
    if (c.lon < x0 - 0.3 || c.lon > x1 + 0.3 || c.lat < y0 - 0.3 || c.lat > y1 + 0.3) continue;
    if (pointInPoly(c.lon, c.lat, poly)) out.push(c);
  }
  if (!out.length) { // tiny polygon: take nearest county centroid
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2; let best = null, bd = 1e9;
    for (const c of GEO.countyList) { const d = distMi(cx, cy, c.lon, c.lat); if (d < bd) { bd = d; best = c; } }
    if (best) out.push(best);
  }
  return out;
}
export function formatCounties(list) {
  const byState = {};
  for (const c of list) (byState[c.st] ||= []).push(c.name);
  return Object.entries(byState).map(([st, names]) => {
    const n = names.slice(0, 6);
    const s = n.length === 1 ? n[0] + ' County' : n.slice(0, -1).join(', ') + ', ' + n.at(-1) + ' Counties';
    return `${s}, ${st}`;
  }).join('; ');
}
export function citiesInPoly(poly, maxTier = 3) {
  const [x0, y0, x1, y1] = polyBBox(poly);
  return GEO.cities.filter(c => c.tier <= maxTier && !c.ca && c.lon >= x0 && c.lon <= x1 && c.lat >= y0 && c.lat <= y1 && pointInPoly(c.lon, c.lat, poly));
}
