// Simulated storm chasers: they pick a storm, drive toward its inflow notch and report tornadoes.
import { offsetMiles, distMi, bearing, DEG } from '../util/core.js';
import { CHASER_FIRST, CHASER_LAST, CHASER_STATUS } from '../data/places.js';
import { nearTown } from '../geo/geodata.js';

const COLORS = ['#ff5fd2', '#ffa44f', '#b88cff', '#6f9dff', '#ff7aa8', '#ffd35a'];

export function createChasers(sim, n) {
  const rng = sim.rng; const { lon, lat } = sim.scenario.region; const used = new Set();
  for (let i = 0; i < n; i++) {
    let name; do { name = `${rng.pick(CHASER_FIRST)} ${rng.pick(CHASER_LAST)}`; } while (used.has(name)); used.add(name);
    const [x, y] = offsetMiles(lon, lat, rng.range(-120, 60), rng.range(-90, 90));
    sim.chasers.push({ name, lon: x, lat: y, target: null, status: 'Repositioning', color: COLORS[i % COLORS.length],
      ox: rng.range(4, 11), oy: rng.range(-3, 6), speed: rng.range(42, 62), trail: [], reported: new Set(), statusUntil: 0 });
  }
}

export function updateChasers(sim, dt) {
  const rng = sim.rng;
  for (const c of sim.chasers) {
    let s = c.target ? sim.stormById.get(c.target) : null;
    if (!s || !s.alive || s.intensity < 0.35 || rng() < 0.0015) {
      let best = null, bs = 0;
      for (const st of sim.storms) {
        if (!st.alive || st.intensity < 0.4) continue;
        const d = distMi(c.lon, c.lat, st.lon, st.lat);
        const sc = (st.meso * 2 + st.intensity) / (1 + d / 60) * (0.7 + rng() * 0.6);
        if (sc > bs) { bs = sc; best = st; }
      }
      c.target = best?.id || null; s = best;
    }
    if (s) {
      // aim for the right-front flank (inflow notch) relative to motion
      const sn = Math.sin(s.dir * DEG), cs = Math.cos(s.dir * DEG);
      const [tx, ty] = offsetMiles(s.lon, s.lat, c.oy * sn + c.ox * cs, c.oy * cs - c.ox * sn);
      const d = distMi(c.lon, c.lat, tx, ty);
      if (d > 0.6) {
        const mi = Math.min(d, c.speed * dt / 3600 * (rng() < 0.08 ? 0.2 : 1)); const b = bearing(c.lon, c.lat, tx, ty) * DEG;
        [c.lon, c.lat] = offsetMiles(c.lon, c.lat, mi * Math.sin(b), mi * Math.cos(b));
      }
      const tor = s.tornadoId ? sim.tornadoById.get(s.tornadoId) : null;
      if (tor?.active) {
        const dt2 = distMi(c.lon, c.lat, tor.lon, tor.lat);
        if (dt2 < 6) c.status = dt2 < 2.5 ? 'Filming' : rng() < 0.5 ? 'Live streaming' : 'Filming';
        if (dt2 < 9 && !c.reported.has(tor.id) && rng() < 0.08) {
          c.reported.add(tor.id);
          sim.log('CHASER', `Chaser report (${c.name}): tornado ${sim.t - tor.start < 240 ? 'touching down' : 'on the ground'} in ${nearTown(tor.lon, tor.lat)}`, { tornado: tor.id });
        }
      } else if (sim.t > c.statusUntil) { c.status = rng.pick(CHASER_STATUS.filter(x => x !== 'Filming' && x !== 'Searching for survivors')); c.statusUntil = sim.t + rng.range(300, 900); }
    }
    if (!c.trail.length || distMi(c.trail.at(-1)[0], c.trail.at(-1)[1], c.lon, c.lat) > 0.7) { c.trail.push([c.lon, c.lat]); if (c.trail.length > 8) c.trail.shift(); }
  }
}
