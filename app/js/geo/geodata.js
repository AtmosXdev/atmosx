// Loads basemap + county data and provides spatial lookups.
import { CITIES, RADARS, OFFICES } from '../data/places.js';
import { distMi, bearing, compass, pointInPoly, polyBBox } from '../util/core.js';

export const GEO = {
  ready: false,
  nation: [], states: [], intl: [], prov: [], counties: [], countyList: [], stateLabels: [],
  cities: CITIES.map(([name, st, lon, lat, tier]) => ({ name, st, lon, lat, tier })),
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
  const [bm, co] = await Promise.all([
    fetchJson('data/basemap.json', n => { a = n; onProgress?.(a + b); }),
    fetchJson('data/counties.json', n => { b = n; onProgress?.(a + b); }),
  ]);
  GEO.nation = bm.nation.map(r => decode(r, bm.q));
  GEO.states = bm.states.map(r => decode(r, bm.q));
  GEO.counties = bm.counties.map(r => decode(r, bm.q));
  GEO.intl = (bm.intl || []).map(r => decode(r, bm.q));
  GEO.prov = (bm.prov || []).map(r => decode(r, bm.q));
  GEO.countyList = co.counties.map(([name, st, lon, lat]) => ({ name, st, lon, lat }));
  GEO.stateLabels = co.stateLabels.map(([st, lon, lat]) => ({ st, lon, lat }));
  GEO.ready = true;
}

export function nearestCity(lon, lat, maxTier = 3, maxMi = 1e9) {
  let best = null, bd = maxMi;
  for (const c of GEO.cities) {
    if (c.tier > maxTier) continue;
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
  return GEO.cities.filter(c => c.tier <= maxTier && c.lon >= x0 && c.lon <= x1 && c.lat >= y0 && c.lat <= y1 && pointInPoly(c.lon, c.lat, poly));
}
