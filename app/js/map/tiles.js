// Live web-map tiles (Esri World Imagery + Esri World Transportation roads).
// Works when the app is opened as a standalone page; inside a sandbox that blocks
// remote images it reports itself unavailable and the map falls back to the bundled image.
import { Bus } from '../util/core.js';

export const TILE_LAYERS = {
  imagery: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', max: 19 },
  roads: { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', max: 19 },
};
export const TILE_CREDIT = 'Imagery: Esri, Maxar, Earthstar Geographics, USDA, USGS · Roads: Esri, HERE, Garmin';

const cache = new Map(); const MAXC = 700;
export const tileStatus = { ok: 0, fail: 0, state: 'unknown', bus: new Bus() }; // state: unknown | live | blocked

function get(layer, z, x, y) {
  const key = `${layer}/${z}/${x}/${y}`; let t = cache.get(key);
  if (t) { cache.delete(key); cache.set(key, t); return t; }
  if (tileStatus.state === 'blocked') return null;
  const img = new Image(); img.crossOrigin = 'anonymous'; img.decoding = 'async';
  t = { img, ok: false, err: false };
  img.onload = () => { t.ok = true; tileStatus.ok++; if (tileStatus.state !== 'live') { tileStatus.state = 'live'; tileStatus.bus.emit('state'); } tileStatus.bus.emit('load'); };
  img.onerror = () => {
    t.err = true; tileStatus.fail++;
    if (!tileStatus.ok && tileStatus.fail >= 4 && tileStatus.state !== 'blocked') { tileStatus.state = 'blocked'; tileStatus.bus.emit('state'); }
  };
  img.src = TILE_LAYERS[layer].url.replace('{z}', z).replace('{y}', y).replace('{x}', x);
  cache.set(key, t);
  if (cache.size > MAXC) cache.delete(cache.keys().next().value);
  return t;
}
function peek(layer, z, x, y) { const t = cache.get(`${layer}/${z}/${x}/${y}`); return t && t.ok ? t : null; }

// Draw one tile layer covering the view. Missing tiles fall back to a loaded parent tile.
export function drawTileLayer(view, ctx, layer, alpha = 1) {
  const L = TILE_LAYERS[layer];
  const z = Math.max(0, Math.min(L.max, Math.round(view.zoom)));
  const n = 2 ** z, W = view.W, ts = W / n;
  const vx0 = view.cx - view.w / 2 / W, vy0 = view.cy - view.h / 2 / W;
  const x0 = Math.floor(vx0 * n), y0 = Math.max(0, Math.floor(vy0 * n));
  const x1 = Math.floor((vx0 + view.w / W) * n), y1 = Math.min(n - 1, Math.floor((vy0 + view.h / W) * n));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 160) return; // safety
  ctx.save(); ctx.globalAlpha = alpha; ctx.imageSmoothingEnabled = true;
  for (let y = y0; y <= y1; y++) for (let xx = x0; xx <= x1; xx++) {
    const x = ((xx % n) + n) % n;
    const dx = (xx / n - vx0) * W, dy = (y / n - vy0) * W;
    const t = get(layer, z, x, y);
    if (t && t.ok) { ctx.drawImage(t.img, dx, dy, ts + 0.5, ts + 0.5); continue; }
    // parent fallback (up to 4 levels)
    for (let k = 1; k <= 4 && z - k >= 0; k++) {
      const p = peek(layer, z - k, x >> k, y >> k); if (!p) continue;
      const f = 2 ** k, sub = 256 / f, sx = (x % f) * sub, sy = (y % f) * sub;
      ctx.drawImage(p.img, sx, sy, sub, sub, dx, dy, ts + 0.5, ts + 0.5); break;
    }
  }
  ctx.restore();
}
