// Ruting kjører her (i en egen tråd på telefonen), så skjermen ikke hakker.
import { plan } from './router.js';
import { makeField } from './wind.js';
import { makeLand, OPEN_WATER } from './land.js';
import { destination, distance } from './geo.js';
import { makeShadow, adjustField } from './shadow.js';
import { roundingPoints, remainingPoints, appendRounding } from './rounding.js';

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

self.onmessage = async ({ data }) => {
  if (data.probe) {
    const land = await landReady;
    const { from, cog, reach } = data.probe;
    // Ligger vi allerede på grunt, gir avstanden forut ingen mening
    const here = land.covers(from) && land.isShallow(from);
    self.postMessage({ probe: { here, distance: here ? null : ahead(land, from, cog, reach) } });
    return;
  }
  const { id, from, legs, rounds = [], points, obs, opts, previous } = data;
  try {
    const land = await landReady;
    const forecast = makeField(points, obs);
    if (!forecast) throw new Error('Mangler vinddata');
    if (opts.shadow) shadow ??= makeShadow(land);
    const field = adjustField(forecast, { shadow: opts.shadow ? shadow : null, shift: opts.shift });
    const results = [];
    let at = from, t0 = Date.now(), tack = opts.tack || 0;
    for (let i = 0; i < legs.length; i++) {
      const base = { ...opts, field, land, t0, tack, compareTacks: i === 0 };
      // Skal merket rundes, seiler vi til første rundingspunkt og så rundt bøyen
      const rd = rounds[i];
      let arc = rd ? roundingPoints(rd.prev, legs[i], rd.next, rd.side) : [];
      if (rd && i === 0) arc = remainingPoints(arc, legs[i], rd.side, at);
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
