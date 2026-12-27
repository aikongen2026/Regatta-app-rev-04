// Ruting kjører her (i en egen tråd på telefonen), så skjermen ikke hakker.
import { plan } from './router.js';
import { makeField } from './wind.js';
import { makeLand, OPEN_WATER } from './land.js';

const landReady = fetch('../data/coast.json').then(r => r.json()).then(makeLand).catch(() => OPEN_WATER);

self.onmessage = async ({ data }) => {
  const { id, from, legs, points, obs, opts, previous } = data;
  try {
    const land = await landReady;
    const field = makeField(points, obs);
    if (!field) throw new Error('Mangler vinddata');
    const results = [];
    let at = from, t0 = Date.now(), tack = opts.tack || 0;
    for (let i = 0; i < legs.length; i++) {
      const base = { ...opts, field, land, t0, tack, compareTacks: i === 0 };
      const r = plan(at, legs[i], base, i === 0 ? previous : null);
      results.push(r);
      if (!r.ok) break;
      at = legs[i]; t0 = r.points[r.points.length - 1].t; tack = r.tack;
    }
    const landInfo = { covered: land.covers(from), onLand: land.covers(from) && land.isLand(from) };
    self.postMessage({ id, results, land: landInfo });
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
