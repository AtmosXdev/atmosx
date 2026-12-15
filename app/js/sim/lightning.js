// Lightning: discrete cloud-to-ground strikes plus an analytic flash-density field.
import { offsetMiles, distMi, miPerDegLon } from '../util/core.js';

export const LIGHTNING_BINS = [
  { min: 25, color: '#ff4fd8', label: '25+' }, { min: 20, color: '#ff3b2f', label: '20+' },
  { min: 15, color: '#ff9f1a', label: '15+' }, { min: 10, color: '#27c95a', label: '10+' },
  { min: 5, color: '#3a7bff', label: '5+' }, { min: 1, color: '#ffd21a', label: '1+' },
];
export const binFor = d => LIGHTNING_BINS.find(b => d >= b.min);

const WINDOW = 15 * 60;

export function generateStrikes(sim, dt) {
  const rng = sim.rng;
  for (const s of sim.storms) {
    if (!s.alive || s.flashRate < 1) continue;
    // displayed CG subset ≈ 1 in 6 flashes
    const lam = s.flashRate / 6 * dt / 60; let n = Math.floor(lam); if (rng() < lam - n) n++;
    for (let i = 0; i < n; i++) {
      const sig = s.R * (rng() < 0.75 ? 1.0 : 2.2);
      const fwd = rng() < 0.3 ? rng.range(0, s.R * 2.5) : 0; // anvil strikes downstream
      const dx = rng.normal() * sig + fwd * Math.sin(s.dir * Math.PI / 180), dy = rng.normal() * sig + fwd * Math.cos(s.dir * Math.PI / 180);
      const [lon, lat] = offsetMiles(s.lon, s.lat, dx, dy);
      sim.strikes.push({ t: sim.t + rng() * dt, lon, lat, pos: rng() < 0.12, ka: Math.round(rng.range(8, 60)) });
    }
  }
  sim.strikes.sort((a, b) => a.t - b.t);
  const cut = sim.t - WINDOW; let k = 0; while (k < sim.strikes.length && sim.strikes[k].t < cut) k++;
  if (k) sim.strikes.splice(0, k);
}

// Flash density, "strikes per sq mi, last 5 min" (simulated scale)
export function densityAt(sim, lon, lat) {
  let d = 0;
  for (const s of sim.storms) {
    if (!s.alive || s.flashRate < 1) continue;
    const dy = (lat - s.lat) * 69.05; if (Math.abs(dy) > s.R * 4) continue;
    const dx = (lon - s.lon) * miPerDegLon(s.lat); if (Math.abs(dx) > s.R * 4) continue;
    const r2 = dx * dx + dy * dy; const sig = s.R, sig2 = s.R * 2.2;
    d += s.flashRate * 5 / (2 * Math.PI * sig * sig) * 11 * Math.exp(-r2 / (2 * sig * sig)) + s.flashRate * 5 / (2 * Math.PI * sig2 * sig2) * 4 * Math.exp(-r2 / (2 * sig2 * sig2));
  }
  return d;
}

export function lightningStats(sim) {
  const last5 = sim.strikes.filter(s => s.t > sim.t - 300 && s.t <= sim.t).length;
  const rate = sim.storms.reduce((a, s) => a + (s.alive ? s.flashRate : 0), 0);
  return { cg5: last5, flashPerMin: Math.round(rate) };
}
