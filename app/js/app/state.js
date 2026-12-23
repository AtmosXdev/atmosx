// Shared application state + event bus. Every view reads the same Simulation instance,
// so radar, polygons, tracks, outlook and dashboards stay synchronised.
import { Bus } from '../util/core.js';
import { Simulation } from '../sim/Simulation.js';
import { makeScenario, cloneScenario, PRESETS } from '../sim/scenario.js';
import { generateOutlook } from '../sim/outlook.js';

export const app = {
  bus: new Bus(),
  sim: null,
  view: 'radar',
  mode: 'REF',
  speed: 10,
  basemap: (typeof window !== 'undefined' && (window.TE_INLINE || /Electron/.test(navigator.userAgent))) ? 'live' : 'imagery',
  playing: false,
  zone: 'Central',
  follow: true,
  selected: null,           // {kind:'storm'|'warning'|'tornado', id}
  opsOpen: false,
  layers: { counties: true, roads: true, cities: true, warnings: true, svr: true, minor: true, watches: true, mds: true, tracks: true, buildings: true, storms: true, lightning: true, chasers: true, radar: true },
  dirtyScenario: false,
};

export function loadScenario(sc, { resume = false } = {}) {
  const s = makeScenario(sc);
  const resumeTo = resume ? s.simTime : 0;
  app.sim = new Simulation(s);
  app.zone = s.zone;
  if (resumeTo) app.sim.runTo(resumeTo);
  app.selected = null; app.playing = false; app.dirtyScenario = false;
  app.bus.emit('scenario');
  return app.sim;
}
export function loadPreset(i) { return loadScenario(cloneScenario(makeScenario(PRESETS[i]))); }

export function resetSim() { app.sim.reset(); app.selected = null; app.bus.emit('reset'); }

// Snapshot of the current scenario for saving (includes resume time + edited outlook + manual events)
export function snapshot(name) {
  const sc = JSON.parse(JSON.stringify(app.sim.scenario));
  if (name) sc.name = name;
  sc.simTime = app.sim.t;
  sc.outlook = app.sim.scenario.outlook || null;
  return sc;
}

export function setOutlook(o, silent = false) {
  app.sim.scenario.outlook = o; app.sim.outlook = o; app.dirtyScenario = true;
  app.bus.emit(silent ? 'outlook-quiet' : 'outlook');
}
export function regenOutlook() { const o = generateOutlook(app.sim.scenario); return o; }
