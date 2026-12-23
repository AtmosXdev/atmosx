// Named scenario storage (browser localStorage) with JSON export/import.
const KEY = 'tornadic-earth.scenarios.v1';
const PREFS = 'tornadic-earth.prefs.v1';

import LZString from '../vendor/lz-string.js';
const dayCache = new Map();   // last saved text of each season day, so unchanged days aren't written again
const unpackStr = v => !v ? null : JSON.parse(v.startsWith('LZ1:') ? LZString.decompressFromUTF16(v.slice(4)) : v);

function read(k, fallback) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }

export const storageOK = (() => { try { localStorage.setItem('__te', '1'); localStorage.removeItem('__te'); return true; } catch { return false; } })();

export function listSaved() {
  const all = read(KEY, {});
  return Object.values(all).sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}
export function getSaved(name) { return read(KEY, {})[name] || null; }
export function saveScenario(sc) {
  const all = read(KEY, {}); const copy = JSON.parse(JSON.stringify(sc));
  copy.savedAt = new Date().toISOString(); all[copy.name] = copy;
  return write(KEY, all) ? copy : null;
}
export function deleteSaved(name) { const all = read(KEY, {}); delete all[name]; return write(KEY, all); }
export function renameSaved(oldName, newName) {
  const all = read(KEY, {}); if (!all[oldName] || all[newName]) return false;
  all[newName] = { ...all[oldName], name: newName }; delete all[oldName]; return write(KEY, all);
}
export function exportJSON(sc) { return JSON.stringify({ app: 'tornadic-earth-sim', version: 1, scenario: sc }, null, 1); }
export function parseImport(text) {
  const o = JSON.parse(text);
  const sc = o.scenario || o;
  if (!sc || typeof sc !== 'object' || !sc.date || !sc.region) throw new Error('This does not look like a TempestX scenario.');
  return sc;
}
export const prefs = {
  get: () => read(PREFS, {}),
  set: patch => write(PREFS, { ...read(PREFS, {}), ...patch }),
};

// Rolling autosave of the current session (separate from named saves)
const AUTO = 'tornadic-earth.autosave.v1';
export const autosave = {
  get: () => read(AUTO, null),
  set: sc => write(AUTO, { ...sc, savedAt: new Date().toISOString() }),
  clear: () => { try { localStorage.removeItem(AUTO); } catch { } },
};

// Season mode saves: one key per season plus a small index for the menu
const SEASONS = 'atmosx.seasons.v1';
export const seasonStore = {
  list: () => read(SEASONS, []),
  // Seasons can be a whole year long, so each day is stored compressed under its own key and only the
  // days that changed are written again. Older single-key saves (plain or compressed) still load.
  get: id => {
    try {
      const s = unpackStr(localStorage.getItem('atmosx.season.' + id)); if (!s) return null;
      if (s.split) {
        const n = s.days; s.days = [];
        for (let i = 0; i < n; i++) { const raw = localStorage.getItem(`atmosx.season.${id}.d${i}`); const str = raw?.startsWith('LZ1:') ? LZString.decompressFromUTF16(raw.slice(4)) : raw; if (!str) break; s.days.push(JSON.parse(str)); dayCache.set(`${id}.${i}`, str); }
        delete s.split;
      }
      return s;
    } catch { return null; }
  },
  save: s => {
    let ok = true;
    try {
      for (let i = 0; i < s.days.length; i++) {
        const k = `${s.id}.${i}`; if (i < s.cur - 2 && dayCache.has(k)) continue;    // finished days don't change
        const str = JSON.stringify(s.days[i]); if (dayCache.get(k) === str) continue;
        localStorage.setItem(`atmosx.season.${s.id}.d${i}`, 'LZ1:' + LZString.compressToUTF16(str)); dayCache.set(k, str);
      }
      localStorage.setItem('atmosx.season.' + s.id, 'LZ1:' + LZString.compressToUTF16(JSON.stringify({ ...s, days: s.days.length, split: 2 })));
    } catch { ok = false; }
    seasonStore.lastOk = ok;
    const idx = read(SEASONS, []).filter(x => x.id !== s.id);
    idx.unshift({ id: s.id, name: s.name, start: s.start, n: s.n, cur: s.cur, finished: s.finished, updated: new Date().toISOString() });
    write(SEASONS, idx); return ok;
  },
  remove: id => { try { localStorage.removeItem('atmosx.season.' + id); Object.keys(localStorage).filter(k => k.startsWith(`atmosx.season.${id}.d`)).forEach(k => localStorage.removeItem(k)); } catch { } write(SEASONS, read(SEASONS, []).filter(x => x.id !== id)); },
};
