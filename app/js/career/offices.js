// Forecaster Career: the major forecast offices. All fictional. Every county in the lower 48 belongs to
// exactly one office (the office whose center is nearest), so together they cover the whole country.
import { GEO } from '../geo/geodata.js';
import { distMi } from '../util/core.js';

// [code, name, headquarters city, lon, lat, time zone, severe weather activity 0..1]
const RAW = [
  ['PCF', 'Pacific Coast Forecast Office', 'Sacramento, CA', -120.6, 38.4, 'Pacific', 0.12],
  ['NWF', 'Northwest Forecast Office', 'Spokane, WA', -118.6, 45.9, 'Pacific', 0.12],
  ['RMF', 'Rocky Mountain Forecast Office', 'Denver, CO', -106.8, 41.0, 'Mountain', 0.45],
  ['DSF', 'Desert Southwest Forecast Office', 'Albuquerque, NM', -109.5, 33.6, 'Mountain', 0.2],
  ['NPF', 'Northern Plains Forecast Office', 'Sioux Falls, SD', -99.0, 45.6, 'Central', 0.75],
  ['CPF', 'Central Plains Forecast Office', 'Wichita, KS', -98.4, 39.6, 'Central', 0.95],
  ['SPF', 'Southern Plains Forecast Office', 'Norman, OK', -98.6, 34.4, 'Central', 1],
  ['TGF', 'Texas Gulf Forecast Office', 'San Antonio, TX', -97.6, 29.6, 'Central', 0.6],
  ['UMF', 'Upper Midwest Forecast Office', 'Minneapolis, MN', -92.0, 45.4, 'Central', 0.6],
  ['MVF', 'Mississippi Valley Forecast Office', 'St. Louis, MO', -91.4, 39.6, 'Central', 0.85],
  ['MSF', 'Mid-South Forecast Office', 'Memphis, TN', -90.6, 33.6, 'Central', 0.95],
  ['GLF', 'Great Lakes Forecast Office', 'Detroit, MI', -85.4, 43.4, 'Eastern', 0.45],
  ['OVF', 'Ohio Valley Forecast Office', 'Louisville, KY', -85.4, 38.6, 'Eastern', 0.65],
  ['SEF', 'Southeast Forecast Office', 'Atlanta, GA', -84.4, 32.9, 'Eastern', 0.65],
  ['FLF', 'Florida Forecast Office', 'Orlando, FL', -81.6, 28.2, 'Eastern', 0.35],
  ['MAF', 'Mid-Atlantic Forecast Office', 'Washington, DC', -77.8, 38.4, 'Eastern', 0.4],
  ['NEF', 'Northeast Forecast Office', 'Albany, NY', -73.6, 42.9, 'Eastern', 0.3],
];
export const OFFICES = RAW.map(([id, name, city, lon, lat, zone, activity]) => ({ id, name, city, lon, lat, zone, activity }));
export const OFFICE_CAP = 3;      // people per office on a server
export const officeById = id => OFFICES.find(o => o.id === id) || null;

export function officeAt(lon, lat) {
  let best = OFFICES[0], bd = 1e9;
  for (const o of OFFICES) { const d = distMi(lon, lat, o.lon, o.lat); if (d < bd) { bd = d; best = o; } }
  return best;
}
// counties (GEO.countyList entries with shapes) of one office, cached
const cache = new Map();
export function officeCounties(id) {
  if (!cache.has(id)) cache.set(id, GEO.countyList.filter(c => c.rings && officeAt(c.lon, c.lat).id === id));
  return cache.get(id);
}
export function officeBBox(id) {
  const cs = officeCounties(id); if (!cs.length) { const o = officeById(id); return [o.lon - 4, o.lat - 3, o.lon + 4, o.lat + 3]; }
  return [Math.min(...cs.map(c => c.lon)) - 0.3, Math.min(...cs.map(c => c.lat)) - 0.3, Math.max(...cs.map(c => c.lon)) + 0.3, Math.max(...cs.map(c => c.lat)) + 0.3];
}
export const inOffice = (id, lon, lat) => officeAt(lon, lat).id === id;
