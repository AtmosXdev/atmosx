// Background worker: works out each radar's bins for a scan so the map never stutters.
// Messages in:  { key, scan?, mode, sites: [{ id, lon, lat }] }  (scan is sent once per key)
// Messages out: { key, id, rgba, q } for each radar, as soon as it is done.
import { computeRadar } from './field.js';

let scans = new Map(), want = null, busy = false;
const done = new Set();   // `${key}|${id}` already sent

self.onmessage = e => {
  const m = e.data;
  if (m.scan) { scans.set(m.key, m.scan); if (scans.size > 3) scans.delete(scans.keys().next().value); }
  want = m;
  if (!busy) step();
};
function step() {
  busy = true;
  const m = want, scan = m && scans.get(m.key);
  const next = scan && m.sites.find(s => !done.has(m.key + '|' + s.id));
  if (!next) { busy = false; return; }
  const r = computeRadar(next, scan, m.mode);
  done.add(m.key + '|' + next.id);
  if (done.size > 2000) done.clear();
  self.postMessage({ key: m.key, id: next.id, rgba: r.rgba, q: r.q }, [r.rgba.buffer, r.q.buffer]);
  setTimeout(step, 0);   // let a newer request in between radars
}
