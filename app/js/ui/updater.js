// Update banner for the Windows app (window.atmosx comes from the desktop shell; absent in the browser).
const A = typeof window !== 'undefined' ? window.atmosx : null;
let box = null, version = '', lastMsg = null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function banner(html, actions = []) {
  if (!box) { box = document.createElement('div'); box.className = 'upd'; document.body.appendChild(box); }
  box.innerHTML = `<div class="upd-t">${html}</div>` + actions.map(([id, t, cls]) => `<button data-a="${id}" class="${cls || ''}">${t}</button>`).join('');
  box.hidden = false;
  box.onclick = e => {
    const a = e.target.dataset?.a; if (!a) return;
    if (a === 'restart') { box.innerHTML = '<div class="upd-t">Restarting…</div>'; A.restart(); }
    if (a === 'later' || a === 'ok') box.hidden = true;
  };
}

// the version shown in the window title and top bar: from the desktop shell, or manifest.json in a browser
const verListeners = [];
export function onVersion(cb) { verListeners.push(cb); if (version) cb(version); }
function setVersion(v) { if (!v || v === '0.0.0') return; version = v; for (const cb of verListeners) cb(v); const el = document.getElementById('app-ver'); if (el) el.textContent = 'v' + v; }

export function initUpdater() {
  if (!A) { if (window.TE_VERSION) setVersion(window.TE_VERSION); if (window.TE_INLINE || location.protocol === 'file:') return; fetch('manifest.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(m => setVersion(m?.version)).catch(() => {}); return; }
  A.info().then(i => { setVersion(i.version); if (i.pending) show({ state: 'ready', version: i.pending }); });
  A.onUpdate(show);
}
function show(m) {
  lastMsg = m;
  if (m.state === 'downloading') banner(`Downloading TempestX ${esc(m.version)}… ${m.done}/${m.total}`);
  else if (m.state === 'ready') banner(`<b>TempestX ${esc(m.version)} is ready.</b> Restart to update. Your saves stay.`, [['restart', 'Restart now', 'go'], ['later', 'Later']]);
  else if (m.state === 'current' && m.manual) banner(`TempestX ${esc(m.version)} is up to date.`, [['ok', 'OK']]);
  else if (m.state === 'error' && m.manual) banner(`Couldn't check for updates (no internet?). TempestX will try again next time it opens.`, [['ok', 'OK']]);
  else if (m.state === 'checking' && box && !box.hidden && box.textContent.includes('up to date')) banner('Checking for updates…');
}
export const isDesktop = () => !!A;
export const appVersion = () => version;
export function checkNow() { if (A) { banner('Checking for updates…'); A.checkForUpdates(); } }
