// Beginner help for Forecaster Career: difficulty levels, the forecast assistant, term explanations,
// warning suggestions, tutorials and friendly feedback. Everything is worked out from the game's own
// simulated weather; nothing here calls an outside service.
import { clamp, distMi, offsetMiles, DEG, compass } from '../util/core.js';
import { catAt, probAt, CAT_SHORT } from '../sim/outlook.js';
import { RISK_NAMES } from '../sim/scenario.js';
import { GEO } from '../geo/geodata.js';
import { valueAt } from './models.js';
import { officeAt, officeCounties, officeById } from './offices.js';

export const DIFFICULTY = {
  beginner: { name: 'Beginner', desc: 'Recommended outlooks, a forecast assistant, warning suggestions and forgiving grades.', xp: 0.75, curve: 0.6 },
  intermediate: { name: 'Intermediate', desc: 'The assistant suggests risk levels and hints; you make every decision.', xp: 1, curve: 0.85 },
  advanced: { name: 'Advanced', desc: 'No help. More model products. Tougher grading and more XP.', xp: 1.25, curve: 1.12 },
};
export const diffOf = p => DIFFICULTY[p?.difficulty] ? p.difficulty : 'beginner';

// ---- term explanations ----
export const GLOSSARY = {
  CAPE: 'How much energy is available for thunderstorms. More CAPE means stronger updrafts.',
  'wind shear': 'How the wind changes speed and direction with height. Strong shear helps storms organize and last.',
  shear: 'How the wind changes speed and direction with height. Strong shear helps storms organize and last.',
  helicity: 'How much the low-level wind can make a storm spin. High values favor rotating storms and tornadoes.',
  SRH: 'Storm-relative helicity: spin near the ground that storms can draw in. 150+ favors tornadoes.',
  dewpoint: 'A measure of moisture in the air. Severe storms usually need dewpoints near 60°F or higher.',
  'lapse rate': 'How fast the air cools as you go up. Steep lapse rates (7+ °C/km) help big hail.',
  LCL: 'The height of the cloud base. Low cloud bases make tornadoes more likely.',
  SCP: 'Supercell Composite Parameter: energy, shear and spin combined. Above 4 supports supercells.',
  STP: 'Significant Tornado Parameter: tornado ingredients combined. Above 1 is notable, above 3 is a strong signal.',
  supercell: 'A thunderstorm with a long-lasting rotating updraft. Supercells make most strong tornadoes and the biggest hail.',
  mesocyclone: 'The rotating part of a supercell, a few miles wide. On velocity radar it shows as red next to green.',
  'hook echo': 'A hook shape on the edge of a storm on reflectivity radar. It often marks where a tornado could form.',
  couplet: 'Strong winds toward the radar (green) right next to winds away (red): a sign of rotation.',
  'debris signature': 'A spot of low correlation coefficient (CC) inside rotation: the radar is seeing debris lofted by a tornado.',
  QLCS: 'Quasi-Linear Convective System: a line of storms. Mostly damaging wind, with brief tornadoes possible.',
  dryline: 'The edge between moist air and very dry air. Storms often form along it in the Plains.',
  'warm front': 'The edge where warm, moist air pushes north. Storms near it can rotate strongly.',
  'cold front': 'The edge of colder air moving in. Often forces a line of storms.',
  'TSTM': 'General thunderstorms: storms likely, but not severe.',
  'Marginal risk': 'Isolated severe storms possible (level 1 of 5).', 'Slight risk': 'Scattered severe storms possible (level 2 of 5).',
  'Enhanced risk': 'Numerous severe storms possible (level 3 of 5).', 'Moderate risk': 'Widespread severe storms likely (level 4 of 5).', 'High risk': 'A major severe weather outbreak expected (level 5 of 5).',
  'tornado probability': 'The chance of a tornado within 25 miles of any point in the area.',
  'probability of detection': 'How many of the real events you warned for.', 'false alarm': 'A warning where nothing severe happened.',
  'lead time': 'How many minutes before a tornado formed your warning was issued.',
  reflectivity: 'How much rain and hail the radar sees. Red, purple and white are the heaviest.',
  velocity: 'Wind moving toward the radar (green) or away (red).', CC: 'Correlation coefficient: how similar the things the radar sees are. A low spot in a storm can mean debris.',
};
const termRe = new RegExp('\\b(' + Object.keys(GLOSSARY).sort((a, b) => b.length - a.length).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'gi');
// wrap known terms (in already-escaped HTML text) so they show a short explanation on hover or click
export function withTerms(escaped, on = true) {
  if (!on) return escaped;
  const seen = new Set();
  return escaped.replace(termRe, m => {
    const key = Object.keys(GLOSSARY).find(k => k.toLowerCase() === m.toLowerCase()); if (!key || seen.has(key.toLowerCase())) return m;
    seen.add(key.toLowerCase());
    return `<span class="term" tabindex="0" data-term="${key}">${m}</span>`;
  });
}

// ---- where an outlook's main area is, in words ----
function areaWords(o, level, officeId) {
  const areas = o.categorical.filter(c => c.level === level);
  if (!areas.length) return '';
  const pts = []; for (const a of areas) for (const p of a.ring) pts.push(p);
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const cities = GEO.cities.filter(c => !c.ca && c.tier <= 2 && areas.some(a => pointIn(c.lon, c.lat, a.ring))).sort((a, b) => a.tier - b.tier).slice(0, 2).map(c => c.name);
  const near = GEO.cities.filter(c => !c.ca && c.tier === 1).sort((a, b) => distMi(cx, cy, a.lon, a.lat) - distMi(cx, cy, b.lon, b.lat))[0];
  const states = [...new Set(officeCounties(officeId).filter(c => areas.some(a => pointIn(c.lon, c.lat, a.ring))).map(c => c.st))].slice(0, 3);
  return { cx, cy, text: cities.length ? `around ${cities.join(' and ')}` : near ? `near ${near.name}` : '', states };
}
function pointIn(x, y, ring) { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }
const STATE = { AL: 'Alabama', AR: 'Arkansas', AZ: 'Arizona', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', IA: 'Iowa', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', MA: 'Massachusetts', MD: 'Maryland', ME: 'Maine', MI: 'Michigan', MN: 'Minnesota', MO: 'Missouri', MS: 'Mississippi', MT: 'Montana', NC: 'North Carolina', ND: 'North Dakota', NE: 'Nebraska', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NV: 'Nevada', NY: 'New York', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VA: 'Virginia', VT: 'Vermont', WA: 'Washington', WI: 'Wisconsin', WV: 'West Virginia', WY: 'Wyoming', DC: 'DC' };

// ---- the forecast assistant ----
// Reads the model (not the real outlook) and explains what it sees, like a forecaster thinking out loud.
export function assistantAdvice(model, rec, sc, officeId, diff) {
  let top = 0; const cs = officeCounties(officeId);
  for (let i = 0; i < cs.length; i += 2) top = Math.max(top, catAt(rec, cs[i].lon, cs[i].lat));
  const peakH = model.startH + 5;
  const out = { level: top, lines: [], why: [], hints: [] };
  if (!top) {
    out.lines.push(`The models show no organized severe threat in your area today. Leaving your outlook empty (or just general thunderstorms) looks right.`);
    const v = model ? Math.round(valueAt(model, 'cape', peakH, officeById(officeId).lon, officeById(officeId).lat) || 0) : 0;
    out.why.push(`Instability near the middle of your area is only about ${v} J/kg of CAPE, not enough for organized severe storms.`);
    out.hints.push('Quiet days count too: forecasting "nothing" correctly scores well.');
    return out;
  }
  const a = areaWords(rec, top, officeId);
  const st = a.states.map(s => STATE[s] || s);
  const place = [a.text, st.length ? `in ${st.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : ''].filter(Boolean).join(' ');
  out.lines.push(`Conditions suggest ${['', 'isolated severe storms', 'scattered severe storms', 'numerous severe storms', 'widespread severe storms', 'a major severe weather outbreak'][top]} ${place}. A ${RISK_NAMES[top]} Risk may be appropriate there.`);
  if (top >= 2) out.lines.push(`Surround it with Marginal${top >= 3 ? ' and Slight' : ''} risk, and general thunderstorms outside that.`);
  if (a.cx != null && model) {
    const cape = Math.round(valueAt(model, 'cape', peakH, a.cx, a.cy) || 0), shear = Math.round(valueAt(model, 'shear', peakH, a.cx, a.cy) || 0);
    const srh = Math.round(valueAt(model, 'srh', peakH + 1, a.cx, a.cy) || 0), stp = +(valueAt(model, 'stp', peakH + 1, a.cx, a.cy) || 0).toFixed(1);
    out.why.push(`CAPE around ${cape} J/kg: ${cape > 2500 ? 'plenty of energy for strong updrafts' : cape > 1200 ? 'enough energy for strong storms' : 'modest energy, so storms may struggle'}.`);
    out.why.push(`Wind shear near ${shear} kt: ${shear >= 45 ? 'strong enough for supercells' : shear >= 35 ? 'enough to organize storms' : 'weak, so storms will be disorganized'}.`);
    if (diff !== 'beginner') out.why.push(`Helicity about ${srh} m²/s² and STP about ${stp}: ${stp >= 3 ? 'a strong tornado signal' : stp >= 1 ? 'some tornado potential' : 'tornadoes look less likely than hail and wind'}.`);
    else out.why.push(stp >= 1 ? 'The tornado ingredients come together in the late afternoon and evening.' : 'Hail and wind look more likely than tornadoes.');
  }
  const tor = Math.max(0, ...(rec.tornado || []).filter(c => cs.some((k, i) => i % 4 === 0 && pointIn(k.lon, k.lat, c.ring))).map(c => c.p));
  if (tor) out.hints.push(`Tornado probability: about ${tor}% looks right where ingredients overlap.`);
  out.hints.push(/QLCS|derecho/i.test(sc.setup) ? 'Storms should form a line: draw your areas long and stretched in the direction storms move.' : 'Storms move with the flow: put the risk a bit downstream (toward the northeast) of where they start.');
  out.hints.push(`Peak timing: ${((peakH - 2) % 12) || 12} to ${((peakH + 3) % 12) || 12} PM local time.`);
  return out;
}
// a short discussion written from the assistant's reading (for beginners)
export function autoDiscussion(adv, sc) {
  const t = adv.level ? `${adv.lines[0]} ${adv.why.join(' ')} ${/QLCS|derecho/i.test(sc.setup) ? 'Storms are expected to organize into a line during the afternoon and evening, with damaging wind the main threat.' : 'Discrete supercells are possible during the afternoon, with large hail, damaging wind and a few tornadoes.'}` : `${adv.lines[0]} ${adv.why.join(' ')} Any storms this afternoon should stay below severe levels.`;
  return t.replace(/\s+/g, ' ').trim();
}

// ---- progressive responsibilities ----
export const DUTIES = [
  { rank: 0, key: 'cat', text: 'Categorical risk outlook (your tornado, wind and hail chances are filled in from it)' },
  { rank: 0, key: 'warn', text: 'Tornado and severe thunderstorm warnings (with suggestions)' },
  { rank: 2, key: 'tor', text: 'Your own tornado probabilities' },
  { rank: 3, key: 'windhail', text: 'Your own wind and hail probabilities' },
  { rank: 4, key: 'sig', text: 'Significant (hatched) areas and outlook updates' },
];
export const dutyOn = (rank, diff, key) => diff === 'advanced' || DUTIES.find(d => d.key === key).rank <= rank;
const AUTO = { 1: [2, 5, 5], 2: [5, 15, 15], 3: [10, 30, 30], 4: [15, 45, 30], 5: [30, 60, 30] };
// fill in probabilities the player isn't responsible for yet, from their categorical areas
export function fillAutoProbs(o, rank, diff) {
  const c = JSON.parse(JSON.stringify(o));
  const fill = (kind, idx) => { if ((c[kind] || []).length) return; c[kind] = c.categorical.filter(a => a.level >= 1).sort((a, b) => a.level - b.level).map(a => ({ p: AUTO[a.level][idx], ring: a.ring })); };
  if (!dutyOn(rank, diff, 'tor')) fill('tornado', 0);
  if (!dutyOn(rank, diff, 'windhail')) { fill('wind', 1); fill('hail', 2); }
  return c;
}

// ---- warning suggestions ----
// The game watches storms in your office and suggests a warning when one turns dangerous.
export function warningSuggestion(sim, officeId, mine, dismissed) {
  const active = mine.filter(w => w.status === 'active');
  let best = null;
  for (const s of sim.storms) {
    if (!s.alive || s.type === 'stratiform' || officeAt(s.lon, s.lat).id !== officeId) continue;
    const tor = s.tornadoId && sim.tornadoById.get(s.tornadoId)?.active;
    const type = tor || s.meso > 0.62 && s.intensity > 0.6 ? 'TOR' : (s.intensity > 0.82 || s.hail >= 1.25 || s.gust >= 60) ? 'SVR' : null;
    if (!type) continue;
    const covered = active.some(w => (w.type === 'TOR' || (type === 'SVR' && w.type === 'SVR')) && pointIn(s.lon, s.lat, w.poly) && w.expires - sim.t > 300);
    if (covered) continue;
    const k = s.id + ':' + type; if (dismissed.has(k) && sim.t - dismissed.get(k) < 1800) continue;
    const score = (type === 'TOR' ? 2 : 1) + s.intensity;
    if (!best || score > best.score) best = { storm: s, type, tor: !!tor, score, key: k };
  }
  if (!best) return null;
  const s = best.storm; const dur = best.type === 'TOR' ? 30 : 45;
  const tag = best.type === 'TOR' ? (best.tor ? 'observed' : 'radar') : null;
  const reasons = [];
  if (best.tor) reasons.push('a tornado is on the ground with this storm');
  else if (best.type === 'TOR') reasons.push(`strong rotation (a mesocyclone, ${Math.round(s.meso * 100)}% strength) in a ${s.type === 'supercell' ? 'supercell' : 'storm'}`);
  if (s.hail >= 1) reasons.push(`hail up to ${s.hail.toFixed(1)} inches`);
  if (s.gust >= 58) reasons.push(`wind gusts near ${Math.round(s.gust)} mph`);
  if (!reasons.length) reasons.push('a very strong core on radar');
  return { key: best.key, stormId: s.id, type: best.type, tag, durMin: dur, poly: suggestPoly(s, best.type, dur), motion: `${compass(s.dir)} at ${Math.round(s.spd)} mph`, reasons, lon: s.lon, lat: s.lat };
}
// a warning box laid along the storm's path
export function suggestPoly(s, type, durMin) {
  const back = 4, ahead = s.spd * durMin / 60 + 4, w0 = type === 'TOR' ? 4 : 7, w1 = type === 'TOR' ? 11 : 17;
  const d = s.dir * DEG, sn = Math.sin(d), cs = Math.cos(d);
  const pt = (along, across) => { const [x, y] = offsetMiles(s.lon, s.lat, along * sn + across * cs, along * cs - across * sn); return [+x.toFixed(4), +y.toFixed(4)]; };
  return [pt(-back, -w0), pt(ahead, -w1), pt(ahead, w1), pt(-back, w0)];
}

const dirWord = b => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(((b % 360) + 360) % 360 / 45) % 8];
// ---- friendly shift feedback ----
export function feedback(res, s, diff, fcO, evPts) {
  const good = [], better = [], tips = [];
  const r = res;
  if (r.issued) {
    if (r.quiet && r.fcMax === 0) good.push('You correctly expected a quiet day.');
    else if (r.outlookScore >= 75) good.push(`Strong outlook: ${r.outlookScore}% accuracy.`);
    else if (r.outlookScore >= 55) good.push('Your outlook caught a good part of the action.');
    const diffLv = r.fcMax - r.obsMax;
    if (diffLv >= 2) better.push(`Your highest risk (${CAT_SHORT[r.fcMax]}) was ${diffLv} levels higher than what the storms supported (${CAT_SHORT[r.obsMax] || 'none'}). Big risks only pay off when lots of severe weather happens.`);
    else if (diffLv <= -2) better.push(`The storms supported about ${CAT_SHORT[r.obsMax]}, but your highest risk was ${CAT_SHORT[r.fcMax] || 'none'}. Don't be afraid to go higher when the ingredients line up.`);
    else if (r.obsMax > 0 && Math.abs(diffLv) <= 1) good.push(`Your risk level (${CAT_SHORT[r.fcMax] || 'none'}) was close to what happened (${CAT_SHORT[r.obsMax]}).`);
    // placement: compare where your main area was with where things happened
    if (fcO && evPts.length >= 3) {
      const lv = Math.max(1, Math.min(r.fcMax, 2)); const areas = fcO.categorical.filter(a => a.level >= lv);
      if (areas.length) {
        const pts = areas.flatMap(a => a.ring); const fx = pts.reduce((a, p) => a + p[0], 0) / pts.length, fy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const ex = evPts.reduce((a, p) => a + p[0], 0) / evPts.length, ey = evPts.reduce((a, p) => a + p[1], 0) / evPts.length;
        const d = distMi(fx, fy, ex, ey);
        if (d > 70) { const b = Math.atan2((ex - fx) * Math.cos(fy * DEG), ey - fy) / DEG; better.push(`Most severe weather happened about ${Math.round(d / 10) * 10} miles ${dirWord(b)} of your risk area.`); }
        else good.push('Your risk area was in the right place.');
      }
    }
    if (r.parts && r.parts.tor < 50 && r.events.tor) better.push('Your tornado probabilities missed where the tornadoes formed. Look for the highest STP and helicity on the models.');
  } else better.push('You skipped the outlook. Even a simple one earns XP.');
  const w = r.warn;
  if (w.torEvents) { if (w.torHit === w.torEvents) good.push(`You warned every tornado${w.lead >= 8 ? ` with ${Math.round(w.lead)} minutes of lead time` : ''}.`); else better.push(`${w.torEvents - w.torHit} of ${w.torEvents} tornadoes had no warning. Watch velocity for red next to green (a couplet).`); }
  if (w.sevEvents >= 3 && w.sevHit / w.sevEvents < 0.4) better.push('Many hail and wind reports happened outside your warnings. Warn the strongest cores (red and purple on reflectivity).');
  if (w.nW && w.falseAl / w.nW > 0.5) better.push(`${w.falseAl} of your ${w.nW} warnings had no severe weather in them. Wait for clearer signs before warning.`);
  if (!w.nEv && !w.nW) good.push('No severe weather in your area and no warnings issued: correct.');
  if (r.disc.score >= 70) good.push('Clear, useful forecast discussion.');
  tips.push(diff === 'beginner' ? 'Tip: the forecast assistant and "Use recommended outlook" are a great starting point. Try nudging the areas toward where the models show the highest values.' : diff === 'intermediate' ? 'Tip: compare the CAPE, shear and STP maps at the peak hour, then put your highest risk where all three overlap.' : 'Tip: scrub the model hours to see when and where ingredients overlap, and remember the model can be off by 50 to 150 miles.');
  if (!good.length) good.push('You completed the shift. Every forecast teaches something.');
  return { good, better, tips };
}

// ---- tutorials ----
// Each step: text, optional view to open, optional element to point at, optional action to wait for.
export const TUTORIALS = [
  { id: 'outlook', name: 'Creating an outlook', mins: 2, needShift: true, steps: [
    { view: 'forecast', sel: '#ol-tabs', text: 'This is your outlook map. The tabs switch between the Categorical risk map and the Tornado, Wind and Hail chance maps.' },
    { sel: '#ol-tools .tl-row', text: 'Pick a risk level here. Colors go from TSTM (general thunderstorms) up to HIGH.' },
    { sel: '#ol-tools [data-tool="place"]', text: 'Click Place, then click the map to drop a ready-made risk area. Try it now!', wait: 'outlook-change' },
    { sel: '#co-issue', text: 'When you are happy with it, write a discussion and press Issue outlook. You can always update it later.' },
  ] },
  { id: 'risks', name: 'How risk categories work', mins: 1, steps: [
    { text: 'There are 5 risk levels: Marginal (1), Slight (2), Enhanced (3), Moderate (4) and High (5). TSTM means storms that should stay below severe.' },
    { text: 'Higher levels mean MORE severe storms, not just stronger ones. A Slight risk means scattered severe storms; a Moderate means widespread severe storms are likely.' },
    { text: 'Risk areas nest inside each other: a Moderate sits inside an Enhanced, inside a Slight, inside a Marginal.' },
    { text: 'Grades reward accuracy: a High risk where little happens scores worse than an honest Slight.' },
  ] },
  { id: 'polygons', name: 'Drawing areas and polygons', mins: 2, needShift: true, steps: [
    { view: 'forecast', sel: '#ol-tools [data-tool="draw"]', text: 'Draw lets you press and drag to outline any shape. Let go to finish. Smooth, rounded shapes look most realistic.' },
    { sel: '#ol-tools [data-tool="erase"]', text: 'Erase removes an area: click inside it. Undo takes back your last change.' },
    { view: 'radar', sel: '#btn-ops', text: 'Warning polygons are different: open Storms, go to Warnings, choose a type, then click corners around the storm and its path. Press Enter to finish.' },
  ] },
  { id: 'probs', name: 'Tornado probabilities', mins: 1, needShift: true, steps: [
    { view: 'forecast', sel: '#ol-tabs [data-layer="tornado"]', text: 'Click the Tornado tab.', wait: 'click' },
    { text: 'A tornado probability is the chance of a tornado within 25 miles of any point. 2% and 5% are common; 10% is a big day; 30% or more is rare and serious.' },
    { text: 'Put the highest chances where the models show high STP and helicity. Hatched (SIG) areas mean strong (EF2+) tornadoes are possible.' },
  ] },
  { id: 'warnings', name: 'Issuing warnings', mins: 2, needShift: true, steps: [
    { view: 'radar', sel: '#btn-ops', text: 'Open the Storms panel. The Warnings tab lets you issue tornado, severe thunderstorm and flash flood warnings.' },
    { text: 'Issue a Tornado Warning for strong rotation or a confirmed tornado. Issue a Severe Thunderstorm Warning for 1-inch hail or 58 mph winds.' },
    { text: 'Draw the polygon along the storm\'s path (it moves northeast most days). Only your office\'s counties count.' },
    { text: 'On Beginner and Intermediate, a suggestion pops up when a storm turns dangerous. You can review it, accept it, change it or ignore it.' },
  ] },
  { id: 'radar', name: 'Reading radar', mins: 2, steps: [
    { view: 'radar', sel: '.botbar .modes, #modes', text: 'Switch between Reflectivity (rain and hail), Velocity (wind toward and away from the radar) and CC (what kind of things the radar sees).' },
    { text: 'Reflectivity: reds and purples are heavy rain and hail. A hook shape on the back of a storm can mark a tornado.' },
    { text: 'Velocity: bright green right next to bright red is a couplet, which means rotation. Tighter and brighter means stronger.' },
    { text: 'CC: a small blue spot of low values inside rotation is a debris signature: a tornado is lofting debris.' },
  ] },
  { id: 'atmos', name: 'Reading the atmosphere', mins: 2, needShift: true, steps: [
    { view: 'career-brief', sel: '#cb-tabs', text: 'These are model forecasts. Each map shows one ingredient for severe storms.' },
    { sel: '#cb-hour', text: 'Drag the hour slider (or press play) to watch the forecast change through the day. Storm energy peaks in the late afternoon.' },
    { text: 'Look for where CAPE (energy), shear (organization) and STP (tornado ingredients) overlap. That is where your highest risk goes.' },
    { text: 'Remember: models can be off by 50 to 150 miles. Hover the map to read exact values.' },
  ] },
];
