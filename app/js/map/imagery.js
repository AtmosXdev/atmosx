// Bundled aerial imagery (USGS The National Map, public domain), packed as 8×8-tile mosaics.
//  z8  — whole US, for regional views
//  z12 — ~30 m/px within a few miles of the built-in scenarios' tornado paths
//  z13 — ~15 m/px right along those paths
import { mercX, mercY } from './MapView.js';

let index = null; const blocks = new Map(); let onLoad = null;
export const imageryCredit = () => index?.credit || '';
export const imageryReady = () => !!index;

export async function loadImageryIndex(cb) {
  onLoad = cb;
  if (typeof window !== 'undefined' && window.TE_INLINE) return null; // standalone file uses live imagery instead
  try { const r = await fetch('imagery/index.json'); if (!r.ok) return null; index = await r.json(); return index; }
  catch { return null; }
}

function block(z, bx, by) {
  const key = `${z}/${bx}_${by}`; let b = blocks.get(key);
  if (b) return b;
  const meta = index.levels[z]?.[`${bx}_${by}`]; if (!meta) return null;
  const img = new Image(); b = { img, ok: false, c0: meta[0], r0: meta[1], mask: new Set(meta[2]) };
  img.onload = () => { b.ok = true; onLoad?.(); };
  img.src = `imagery/${key}.jpg`;
  blocks.set(key, b); return b;
}

// Draw one level into a context whose view is described by (W, vx0, vy0, w, h)
function drawLevel(ctx, z, W, vx0, vy0, w, h, perTile) {
  const lv = index.levels[z]; if (!lv) return;
  const n = 2 ** z, ts = W / n;
  const tx0 = Math.floor(vx0 * n), ty0 = Math.floor(vy0 * n), tx1 = Math.floor((vx0 + w / W) * n), ty1 = Math.floor((vy0 + h / W) * n);
  for (let by = Math.floor(ty0 / 8); by <= Math.floor(ty1 / 8); by++) for (let bx = Math.floor(tx0 / 8); bx <= Math.floor(tx1 / 8); bx++) {
    if (!lv[`${bx}_${by}`]) continue;
    const b = block(z, bx, by); if (!b || !b.ok) continue;
    if (!perTile) { // whole mosaic in one draw (fully covered levels)
      const x = ((bx * 8 + b.c0) / n - vx0) * W, y = ((by * 8 + b.r0) / n - vy0) * W;
      ctx.drawImage(b.img, x, y, b.img.width / 256 * ts + 0.5, b.img.height / 256 * ts + 0.5); continue;
    }
    for (const m of b.mask) {
      const tx = bx * 8 + (m % 8), ty = by * 8 + Math.floor(m / 8);
      if (tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) continue;
      ctx.drawImage(b.img, (m % 8 - b.c0) * 256, (Math.floor(m / 8) - b.r0) * 256, 256, 256, (tx / n - vx0) * W, (ty / n - vy0) * W, ts + 0.6, ts + 0.6);
    }
  }
}

export function drawImagery(view, ctx) {
  if (!index) return;
  const W = view.W, vx0 = view.cx - view.w / 2 / W, vy0 = view.cy - view.h / 2 / W;
  ctx.save(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium';
  if (view.zoom >= 5) drawLevel(ctx, 8, W, vx0, vy0, view.w, view.h, false);
  if (view.zoom >= 10) drawLevel(ctx, 12, W, vx0, vy0, view.w, view.h, true);
  if (view.zoom >= 11) drawLevel(ctx, 13, W, vx0, vy0, view.w, view.h, true);
  ctx.restore();
}

// Is there detailed imagery near this point? (used to pick a sensible max zoom)
export function hasDetailAt(lon, lat) {
  if (!index) return false; const n = 2 ** 12; const tx = Math.floor(mercX(lon) * n), ty = Math.floor(mercY(lat) * n);
  const b = index.levels[12]?.[`${tx >> 3}_${ty >> 3}`]; return !!b && b[2].includes((tx % 8) + 8 * (ty % 8));
}
