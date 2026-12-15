// Named scenario storage (browser localStorage) with JSON export/import.
const KEY = 'tornadic-earth.scenarios.v1';
const PREFS = 'tornadic-earth.prefs.v1';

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
  if (!sc || typeof sc !== 'object' || !sc.date || !sc.region) throw new Error('This does not look like a AtmosX scenario.');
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
