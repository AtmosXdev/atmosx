// Christmas theme: gentle falling snow on the loading screen and main menu (never over the radar map).
const flakes = [];
let cvs = [], raf = 0, last = 0;

function make(w, h, any) {
  const z = Math.random();                                // depth: far flakes are small, faint and slow
  return { x: Math.random() * w, y: any ? Math.random() * h : -10, r: 0.8 + z * 2.8, a: 0.35 + z * 0.55, vy: 18 + z * 46, sway: Math.random() * 6.28, sw: 0.4 + Math.random() * 0.9 };
}
function frame(now) {
  raf = 0;
  const live = cvs.filter(c => c.isConnected && c.getClientRects().length && !c.closest('[hidden]'));
  if (!live.length || document.documentElement.dataset.theme !== 'christmas') { last = 0; return; }
  const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016); last = now;
  for (const c of live) {
    const w = c.clientWidth, h = c.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const want = Math.round(Math.min(220, w * h / 9000));
    while (flakes.length < want) flakes.push(make(w, h, true));
    if (flakes.length > want) flakes.length = want;
    g.fillStyle = '#fff';
    for (const f of flakes) {
      f.y += f.vy * dt; f.sway += f.sw * dt; f.x += Math.sin(f.sway) * 14 * dt + 6 * dt;
      if (f.y > h + 8 || f.x > w + 8) Object.assign(f, make(w, h, false), { x: Math.random() * w });
      g.globalAlpha = f.a; g.beginPath(); g.arc(f.x, f.y, f.r, 0, 6.283); g.fill();
    }
    g.globalAlpha = 1;
  }
  raf = requestAnimationFrame(frame);
}
export function snowKick() { if (!raf) raf = requestAnimationFrame(frame); }
// adds a snow layer inside each element and keeps it falling while that element is on screen
export function initSnow(...hosts) {
  for (const host of hosts) {
    if (!host) continue;
    const c = document.createElement('canvas'); c.className = 'snow'; host.prepend(c); cvs.push(c);
    new MutationObserver(snowKick).observe(host, { attributes: true, attributeFilter: ['hidden', 'class'] });
  }
  new MutationObserver(snowKick).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  snowKick();
}
