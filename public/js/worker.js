// Ruting kjører her (i en egen tråd på telefonen), så skjermen ikke hakker.
import { plan } from './router.js';
import { makeField, dataGaps } from './wind.js';
import { makeLand, OPEN_WATER } from './land.js';
import { destination, distance } from './geo.js';
import { makeShadow, adjustField } from './shadow.js';
import { roundingPoints, appendRounding } from './rounding.js';
import { courseRun, assess, shifted, altField, SCENARIOS } from './briefing.js';

const json = url => fetch(url).then(r => r.json());
const landReady = Promise.all([json('../data/coast.json'), json('../data/depth.json').catch(() => null)])
  .then(([coast, depth]) => makeLand(coast, depth)).catch(() => OPEN_WATER);

/** Hvor langt er det til land eller grunt vann rett forut? */
function ahead(land, from, cog, reach) {
  for (let d = 30; d <= reach; d += 30) {
    if (!land.clear(from, destination(from, cog, d))) return d;
  }
  return null;
}

let shadow = null;

// Banebriefing: hele banen regnet med varselet, med endret vind og med den andre modellen
async function brief({ points, obs, start, legs, t0, opts }) {
  try {
    const land = await landReady;
    const main = makeField(points, obs), other = altField(points);
    if (!main) throw new Error('Mangler vinddata');
    if (opts.shadow) shadow ??= makeShadow(land);
    const wrap = f => adjustField(f, { shadow: opts.shadow ? shadow : null });
    const scenarios = SCENARIOS.map(s => ({ ...s, field: s.id === 'base' ? wrap(main) : shifted(wrap(main), s) }));
    if (other) scenarios.push({ id: 'icon', name: 'DWD ICON', field: wrap(other) });
    const runs = [];
    for (const s of scenarios) {
      runs.push({ id: s.id, name: s.name, legs: courseRun({ start, legs, field: s.field, land, opts: { ...opts, until: dataGaps(points, t0)?.end }, t0 }) });
      self.postMessage({ done: runs.length, total: scenarios.length, legs: assess(runs), runs, second: !!other });
    }
  } catch (err) {
    self.postMessage({ error: err.message });
  }
}

self.onmessage = async ({ data }) => {
  if (data.probe) {
    const land = await landReady;
    const { from, cog, reach } = data.probe;
    // Ligger vi allerede på grunt, gir avstanden forut ingen mening
    const here = land.covers(from) && land.isShallow(from);
    self.postMessage({ probe: { here, distance: here ? null : ahead(land, from, cog, reach) } });
    return;
  }
  if (data.briefing) return brief(data.briefing);
  const { id, now, from, legs, rounds = [], points, obs, opts, previous } = data;
  try {
    const land = await landReady;
    const forecast = makeField(points, obs);
    if (!forecast) throw new Error('Mangler vinddata');
    if (opts.shadow) shadow ??= makeShadow(land);
    const field = adjustField(forecast, { shadow: opts.shadow ? shadow : null, shift: opts.shift });
    const results = [];
    let at = from, t0 = now ?? Date.now(), tack = opts.tack || 0;
    for (let i = 0; i < legs.length; i++) {
      const base = { ...opts, field, land, t0, tack, compareTacks: i === 0 };
      // Skal merket rundes, seiler vi til første rundingspunkt og så rundt bøyen
      const rd = rounds[i];
      const arc = rd ? roundingPoints(rd.prev, legs[i], rd.next, rd.side, i === 0 ? rd.done : undefined) : [];
      const target = arc.length ? arc[0] : legs[i];
      const before = i === 0 && previous ? { ...previous, points: previous.points.filter(p => !p.arc) } : null;
      let r = plan(at, target, base, before);
      if (!r.ok && arc.length && distance(at, target) < 5) r = { ok: true, points: [{ lat: at[0], lon: at[1], t: t0 }], maneuvers: [], meters: 0, seconds: 0, heading: null, cog: null, twa: null, tack };
      if (r.ok && arc.length) {
        appendRounding(r, arc);
        const first = r.points[1];
        if (r.heading == null && first) Object.assign(r, { heading: Math.round(first.heading), cog: Math.round(first.cog) });
      }
      results.push(r);
      if (!r.ok) break;
      const end = r.points[r.points.length - 1];
      at = [end.lat, end.lon]; t0 = end.t; tack = r.tack;
    }
    const landInfo = { covered: land.covers(from), depth: land.hasDepth, onLand: land.covers(from) && land.isLand(from) };
    self.postMessage({ id, results, land: landInfo });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
