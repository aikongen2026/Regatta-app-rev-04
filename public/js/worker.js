// Ruting kjører her (i en egen tråd på telefonen), så skjermen ikke hakker.
import { plan } from './router.js';
import { makeField } from './wind.js';
import { makeLand, OPEN_WATER } from './land.js';
import { destination } from './geo.js';
import { makeShadow, adjustField } from './shadow.js';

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
  const { id, from, legs, points, obs, opts, previous } = data;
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
      const r = plan(at, legs[i], base, i === 0 ? previous : null);
      results.push(r);
      if (!r.ok) break;
      at = legs[i]; t0 = r.points[r.points.length - 1].t; tack = r.tack;
    }
    const landInfo = { covered: land.covers(from), depth: land.hasDepth, onLand: land.covers(from) && land.isLand(from) };
    self.postMessage({ id, results, land: landInfo });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
