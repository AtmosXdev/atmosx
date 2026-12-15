// Canvas map engine: Web Mercator camera, pan/zoom (mouse, wheel, touch),
// cached basemap rendering and city labels. Overlays are drawn by callers.
import { GEO } from '../geo/geodata.js';
import { ROADS, RIVERS } from '../data/places.js';
import { Bus, clamp } from '../util/core.js';
import { drawTileLayer, tileStatus } from './tiles.js';
import { drawImagery } from './imagery.js';

const TILE = 256;
export const mercX = lon => (lon + 180) / 360;
export const mercY = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
export const invMercY = y => 360 / Math.PI * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90;

function prep(line) {
  if (line.mx) return line;
  const n = line.xs.length; line.mx = new Float64Array(n); line.my = new Float64Array(n);
  for (let i = 0; i < n; i++) { line.mx[i] = mercX(line.xs[i]); line.my[i] = mercY(line.ys[i]); }
  const b = line.bbox; line.mb = [mercX(b[0]), mercY(b[3]), mercX(b[2]), mercY(b[1])];
  return line;
}
const lineFromCoords = coords => ({ xs: coords.map(c => c[0]), ys: coords.map(c => c[1]), bbox: [Math.min(...coords.map(c => c[0])), Math.min(...coords.map(c => c[1])), Math.max(...coords.map(c => c[0])), Math.max(...coords.map(c => c[1]))] });
const ROAD_LINES = ROADS.map(([name, c]) => Object.assign(lineFromCoords(c), { name }));
const RIVER_LINES = RIVERS.map(([name, c]) => Object.assign(lineFromCoords(c), { name }));

export const STYLES = {
  live: { bg: '#0d1520', live: true, county: 'rgba(255,255,255,0.16)', state: 'rgba(255,255,255,0.78)', coast: null, road: null, river: null },
  imagery: { bg: '#0d1520', land: '#3a3a32', sat: true, imagery: true, county: 'rgba(255,255,255,0.14)', state: 'rgba(255,255,255,0.72)', coast: 'rgba(255,255,255,0.35)', road: 'rgba(235,215,175,0.45)', river: null },
  satellite: { bg: '#0d1520', land: '#3a3a32', sat: true, county: 'rgba(255,255,255,0.13)', state: 'rgba(255,255,255,0.6)', coast: 'rgba(255,255,255,0.45)', road: 'rgba(235,215,175,0.5)', river: 'rgba(120,170,220,0.5)' },
  radar: { bg: '#15181c', land: '#262b30', county: 'rgba(200,205,210,0.13)', state: 'rgba(225,228,232,0.55)', coast: 'rgba(225,228,232,0.6)', road: 'rgba(214,190,150,0.42)', river: 'rgba(90,140,190,0.45)', terrain: true },
  polygons: { bg: '#121417', land: '#1d2126', county: 'rgba(200,205,210,0.05)', state: 'rgba(200,205,210,0.45)', coast: 'rgba(200,205,210,0.5)', road: null, river: null },
  tracks: { bg: '#4c565e', land: '#7a8084', county: null, state: 'rgba(255,255,255,0.75)', stateDash: [3, 3], coast: 'rgba(255,255,255,0.75)', road: null, river: null },
  outlook: { bg: '#15171a', land: '#24282d', county: null, state: 'rgba(200,205,210,0.35)', coast: 'rgba(220,224,228,0.6)', road: null, river: null },
};

let _tile = null;
function patchTile() {
  if (_tile) return _tile;
  _tile = document.createElement('canvas'); _tile.width = _tile.height = 256; const c = _tile.getContext('2d');
  const cols = ['#2f4a22', '#8a7650', '#4f5e30', '#1d2e18', '#6b6a3a'];
  let h = 12345; const r = () => (h = (h * 1103515245 + 12345) >>> 0) / 4294967296;
  for (let y = 0; y < 256; y += 8) for (let x = 0; x < 256; x += 8) { if (r() < 0.45) continue; c.globalAlpha = 0.4 + r() * 0.6; c.fillStyle = cols[Math.floor(r() * cols.length)]; c.fillRect(x, y, 8 * (1 + Math.floor(r() * 3)), 8); }
  return _tile;
}

export class MapView {
  constructor(canvas, opts = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.style = STYLES[opts.style || 'radar'];
    this.minZoom = opts.minZoom ?? 3.2; this.maxZoom = opts.maxZoom ?? 13;
    this.cx = mercX(-96); this.cy = mercY(38); this.zoom = 4.2;
    this.bus = new Bus();
    this.base = document.createElement('canvas'); this.baseDirty = true; this.pad = 260;
    this.showCounties = true; this.showRoads = true; this.showCities = true; this.cityLabelColor = '#fff';
    this.labelCache = null;
    this.interactive = true; this.drawMode = false;
    this._bind();
    const ro = new ResizeObserver(() => this.resize()); ro.observe(canvas.parentElement); this._ro = ro;
    this.resize();
  }
  get W() { return TILE * Math.pow(2, this.zoom); }
  resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr); this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = this.w + 'px'; this.canvas.style.height = this.h + 'px';
    this.base.width = Math.round((this.w + 2 * this.pad) * this.dpr); this.base.height = Math.round((this.h + 2 * this.pad) * this.dpr);
    this.baseDirty = true; this.invalidate();
  }
  // view moved: labels need re-layout; the cached base map is reused while the move stays inside its margin
  invalidate() { this.labelCache = null; this.bus.emit('change'); }
  refreshBase() { this.baseDirty = true; this.invalidate(); }

  // ---- projection ----
  project(lon, lat) {
    const W = this.W;
    return [(mercX(lon) - this.cx) * W + this.w / 2, (mercY(lat) - this.cy) * W + this.h / 2];
  }
  projectM(mx, my) { const W = this.W; return [(mx - this.cx) * W + this.w / 2, (my - this.cy) * W + this.h / 2]; }
  unproject(sx, sy) {
    const W = this.W;
    const mx = this.cx + (sx - this.w / 2) / W, my = this.cy + (sy - this.h / 2) / W;
    return [mx * 360 - 180, invMercY(my)];
  }
  // pixels per mile at latitude
  pxPerMile(lat) { return this.W / (40075 * 0.621371 * Math.cos(lat * Math.PI / 180)); }
  bounds() { const [l, t] = this.unproject(0, 0), [r, b] = this.unproject(this.w, this.h); return [l, b, r, t]; }

  setView(lon, lat, zoom) {
    this.cx = mercX(lon); this.cy = mercY(lat);
    if (zoom != null) this.zoom = clamp(zoom, this.minZoom, this.maxZoom);
    this.invalidate();
  }
  center() { return [this.cx * 360 - 180, invMercY(this.cy)]; }
  panTo(lon, lat, k = 1) {
    const tx = mercX(lon), ty = mercY(lat);
    this.cx += (tx - this.cx) * k; this.cy += (ty - this.cy) * k; this.invalidate();
  }
  zoomAt(sx, sy, dz) {
    const [lon, lat] = this.unproject(sx, sy);
    this.zoom = clamp(this.zoom + dz, this.minZoom, this.maxZoom);
    const W = this.W; // keep point under cursor fixed
    this.cx = mercX(lon) - (sx - this.w / 2) / W; this.cy = mercY(lat) - (sy - this.h / 2) / W;
    this.invalidate();
  }
  fitBounds(lon0, lat0, lon1, lat1, pad = 40) {
    const dx = Math.abs(mercX(lon1) - mercX(lon0)), dy = Math.abs(mercY(lat1) - mercY(lat0));
    const z = Math.log2(Math.min((this.w - pad * 2) / (dx * TILE), (this.h - pad * 2) / (dy * TILE)));
    this.zoom = clamp(z, this.minZoom, this.maxZoom);
    this.cx = (mercX(lon0) + mercX(lon1)) / 2; this.cy = (mercY(lat0) + mercY(lat1)) / 2; this.invalidate();
  }

  // ---- interaction ----
  _bind() {
    const c = this.canvas; const pts = new Map(); let moved = 0, last = null, pinch = null;
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]); moved = 0; last = [e.offsetX, e.offsetY];
      this.bus.emit('pdown', [e.offsetX, e.offsetY], this.unproject(e.offsetX, e.offsetY));
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: this.zoom }; }
    });
    c.addEventListener('pointermove', e => {
      const p = [e.offsetX, e.offsetY];
      this.bus.emit('hover', p, this.unproject(...p));
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, p);
      if (this.panLock && pts.size === 1) { this.bus.emit('pmove', p, this.unproject(...p)); moved += 10; return; }
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        this.zoomAt(mid[0], mid[1], pinch.z + Math.log2(d / pinch.d) - this.zoom); moved += 10; return;
      }
      if (!this.interactive) return;
      const dx = p[0] - last[0], dy = p[1] - last[1]; moved += Math.abs(dx) + Math.abs(dy); last = p;
      if (moved > 3) { this.cx -= dx / this.W; this.cy -= dy / this.W; this.invalidate(); this.bus.emit('userpan'); }
    });
    const up = e => {
      if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
      this.bus.emit('pup', [e.offsetX, e.offsetY], this.unproject(e.offsetX, e.offsetY));
      if (moved <= 4 && e.type === 'pointerup') this.bus.emit('click', [e.offsetX, e.offsetY], this.unproject(e.offsetX, e.offsetY), e);
    };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => {
      e.preventDefault(); if (!this.interactive) return;
      const dz = -e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0022);
      this.zoomAt(e.offsetX, e.offsetY, clamp(dz, -0.6, 0.6)); this.bus.emit('userpan');
    }, { passive: false });
    c.addEventListener('dblclick', e => {
      if (this.drawMode) { this.bus.emit('dblclick', this.unproject(e.offsetX, e.offsetY)); return; }
      this.zoomAt(e.offsetX, e.offsetY, e.shiftKey ? -1 : 1);
    });
  }

  // ---- drawing helpers ----
  _strokeLines(ctx, lines, minZoomPx = 0.8) {
    const W = this.W, ox = this.cx - this.w / 2 / W, oy = this.cy - this.h / 2 / W;
    const vx0 = ox, vy0 = oy, vx1 = ox + this.w / W, vy1 = oy + this.h / W;
    ctx.beginPath();
    for (const raw of lines) {
      const l = prep(raw), b = l.mb;
      if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
      const mx = l.mx, my = l.my, n = mx.length;
      let px = (mx[0] - ox) * W, py = (my[0] - oy) * W; ctx.moveTo(px, py);
      for (let i = 1; i < n; i++) {
        const x = (mx[i] - ox) * W, y = (my[i] - oy) * W;
        if (i < n - 1 && Math.abs(x - px) + Math.abs(y - py) < minZoomPx) continue;
        ctx.lineTo(x, y); px = x; py = y;
      }
    }
    ctx.stroke();
  }
  _fillRings(ctx, rings) { this._pathRings(ctx, rings); ctx.fill('evenodd'); }
  _pathRings(ctx, rings) {
    const W = this.W, ox = this.cx - this.w / 2 / W, oy = this.cy - this.h / 2 / W;
    ctx.beginPath();
    for (const raw of rings) {
      const l = prep(raw), n = l.mx.length;
      ctx.moveTo((l.mx[0] - ox) * W, (l.my[0] - oy) * W);
      for (let i = 1; i < n; i++) ctx.lineTo((l.mx[i] - ox) * W, (l.my[i] - oy) * W);
      ctx.closePath();
    }
  }
  pathLonLat(ctx, coords, close = false) {
    ctx.beginPath();
    coords.forEach(([lon, lat], i) => { const [x, y] = this.project(lon, lat); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (close) ctx.closePath();
  }

  renderBase() {
    const rw = this.w, rh = this.h; this.w = rw + 2 * this.pad; this.h = rh + 2 * this.pad; // render with a margin
    try { this._renderBase(); } finally { this.w = rw; this.h = rh; }
    this.bcx = this.cx; this.bcy = this.cy; this.bzoom = this.zoom; this.baseDirty = false;
  }
  _renderBase() {
    const s = this.style, ctx = this.base.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (s.live) ctx.clearRect(0, 0, this.w, this.h); else { ctx.fillStyle = s.bg; ctx.fillRect(0, 0, this.w, this.h); }
    if (!GEO.ready) return;
    if (s.live) { /* imagery is drawn live underneath; base holds only borders */ }
    else if (s.sat && GEO.sat) this._satellite(ctx);
    else { ctx.fillStyle = s.land; this._fillRings(ctx, GEO.nation); if (s.terrain && this.zoom > 5.5) this._terrain(ctx); }
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (s.river && this.zoom > 5) { ctx.strokeStyle = s.river; ctx.lineWidth = this.zoom > 8 ? 2 : 1.2; this._strokeLines(ctx, RIVER_LINES); }
    if (s.county && this.showCounties && this.zoom > 5.3) {
      ctx.strokeStyle = s.county; ctx.lineWidth = this.zoom > 9 ? 1 : 0.7; this._strokeLines(ctx, GEO.counties, this.zoom > 8 ? 0.6 : 1.5);
    }
    if (s.road && this.showRoads && this.zoom > 5.6 && !(s.imagery && this.zoom > 9.5)) {
      ctx.strokeStyle = s.road; ctx.lineWidth = this.zoom > 9 ? 2.2 : 1.3; this._strokeLines(ctx, ROAD_LINES);
    }
    if (s.state) {
      ctx.strokeStyle = s.state; ctx.lineWidth = this.zoom > 8 ? 1.9 : 1.45; // >1px so straight N-S / E-W borders don't blur out
      if (s.stateDash) ctx.setLineDash(s.stateDash);
      this._strokeLines(ctx, GEO.states, 0.8);
      this._strokeLines(ctx, GEO.prov, 0.8); ctx.setLineDash([]);
      // international borders (Canada, Mexico): a bit heavier than state lines
      ctx.lineWidth = this.zoom > 8 ? 2.6 : 2; this._strokeLines(ctx, GEO.intl, 0.8);
    }
    if (s.coast) { ctx.strokeStyle = s.coast; ctx.lineWidth = 1.1; if (s.stateDash) ctx.setLineDash(s.stateDash); this._strokeLines(ctx, GEO.nation, 0.8); ctx.setLineDash([]); }
    this.baseDirty = false;
  }
  _satellite(ctx) {
    const { img, meta } = GEO.sat; const W = this.W;
    const vx0 = this.cx - this.w / 2 / W, vy0 = this.cy - this.h / 2 / W, vx1 = vx0 + this.w / W, vy1 = vy0 + this.h / W;
    const ix0 = Math.max(vx0, meta.mx0), iy0 = Math.max(vy0, meta.my0), ix1 = Math.min(vx1, meta.mx1), iy1 = Math.min(vy1, meta.my1);
    if (ix1 > ix0 && iy1 > iy0) {
      const kx = meta.w / (meta.mx1 - meta.mx0), ky = meta.h / (meta.my1 - meta.my0);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(img, (ix0 - meta.mx0) * kx, (iy0 - meta.my0) * ky, (ix1 - ix0) * kx, (iy1 - iy0) * ky,
        (ix0 - vx0) * W, (iy0 - vy0) * W, (ix1 - ix0) * W, (iy1 - iy0) * W);
    }
    if (this.style.imagery) {
      drawImagery(this, ctx);
      // dark, slightly purple tint like professional radar viewers, lighter when zoomed in close
      ctx.fillStyle = `rgba(22,10,28,${this.zoom > 11.5 ? 0.3 : this.zoom > 8 ? 0.38 : 0.3})`; ctx.fillRect(0, 0, this.w, this.h);
      return;
    }
    // close in, overlay a geo-anchored field/forest patchwork so the ground isn't a blur
    if (this.zoom > 7.5) {
      const pat = ctx.createPattern(patchTile(), 'repeat'); const sc = this.zoom > 10 ? 0.75 : 1;
      pat.setTransform(new DOMMatrix().translate(-((vx0 * W) % (256 * sc)), -((vy0 * W) % (256 * sc))).scale(sc));
      ctx.save(); this._pathRings(ctx, GEO.nation); ctx.clip('evenodd');
      ctx.globalAlpha = Math.min(0.22, (this.zoom - 7.5) * 0.08); ctx.fillStyle = pat; ctx.fillRect(0, 0, this.w, this.h);
      ctx.restore(); ctx.globalAlpha = 1;
    }
    ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(0, 0, this.w, this.h); // dim so radar colors pop
  }
  // subtle geo-anchored land texture so the radar ground isn't flat
  _terrain(ctx) {
    const step = 14; const W = this.W;
    ctx.save(); this._pathRings(ctx, GEO.nation); ctx.clip('evenodd');
    ctx.globalAlpha = 0.03;
    for (let y = 0; y < this.h; y += step) for (let x = 0; x < this.w; x += step) {
      const gx = Math.floor((this.cx * W + x - this.w / 2) / step), gy = Math.floor((this.cy * W + y - this.h / 2) / step);
      const h = ((gx * 73856093) ^ (gy * 19349663)) >>> 0;
      if (h % 3) continue;
      ctx.fillStyle = h % 2 ? '#8a7a5a' : '#4a5a40'; ctx.fillRect(x, y, step, step);
    }
    ctx.globalAlpha = 1; ctx.restore();
  }

  drawBase() {
    let dx = (this.cx - this.bcx) * this.W, dy = (this.cy - this.bcy) * this.W;
    if (this.baseDirty || this.bzoom !== this.zoom || !(Math.abs(dx) < this.pad - 2 && Math.abs(dy) < this.pad - 2)) { this.renderBase(); dx = dy = 0; }
    const ctx = this.ctx; ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.style.bg; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.style.live) {
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      drawTileLayer(this, ctx, 'imagery');
      // dim for radar contrast, less when zoomed in close so houses stay clear
      ctx.fillStyle = `rgba(0,0,0,${this.zoom > 13 ? 0.08 : this.zoom > 10 ? 0.18 : 0.3})`; ctx.fillRect(0, 0, this.w, this.h);
      if (this.showRoads && this.zoom > 5.5) drawTileLayer(this, ctx, 'roads', this.zoom > 11 ? 0.95 : 0.75);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    ctx.drawImage(this.base, Math.round((-this.pad - dx) * this.dpr), Math.round((-this.pad - dy) * this.dpr));
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // City labels with collision avoidance. extraBlocked = array of [x,y,w,h] screen rects
  drawLabels(ctx, opts = {}) {
    if (!this.showCities && !opts.force) return;
    if (!this.labelCache) {
      const z = this.zoom, placed = [], out = [];
      const tierMax = z < 4.6 ? 1 : z < 6.2 ? 1 : z < 7.4 ? 2 : 3;
      const cities = GEO.cities.filter(c => c.tier <= tierMax).sort((a, b) => a.tier - b.tier);
      for (const c of cities) {
        const [x, y] = this.project(c.lon, c.lat);
        if (x < -40 || y < -20 || x > this.w + 40 || y > this.h + 20) continue;
        const fs = c.tier === 1 ? 13 : c.tier === 2 ? 12 : 11.5;
        const wd = c.name.length * fs * 0.56 + 8, r = [x + 4, y - fs / 2 - 2, wd, fs + 4];
        if (placed.some(p => r[0] < p[0] + p[2] && r[0] + r[2] > p[0] && r[1] < p[1] + p[3] && r[1] + r[3] > p[1])) continue;
        placed.push(r); out.push({ c, x, y, fs });
      }
      this.labelCache = out;
    }
    ctx.save(); ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    for (const { c, x, y, fs } of this.labelCache) {
      ctx.font = `${c.tier === 1 ? 600 : 500} ${fs}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = opts.dot || '#fff'; ctx.beginPath(); ctx.arc(x, y, c.tier === 3 ? 1.8 : 2.4, 0, 7); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.lineWidth = 3; ctx.strokeText(c.name, x + 6, y);
      ctx.fillStyle = opts.color || (c.tier === 3 ? '#e8e8e8' : '#fff'); ctx.fillText(c.name, x + 6, y);
    }
    ctx.restore();
  }
  drawStateLabels(ctx) {
    if (this.zoom > 6.5) return;
    ctx.save(); ctx.font = '600 11px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(220,225,230,0.28)';
    for (const s of GEO.stateLabels) { const [x, y] = this.project(s.lon, s.lat); ctx.fillText(s.st, x, y); }
    ctx.restore();
  }
}
