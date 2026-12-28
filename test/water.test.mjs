import test from 'node:test';
import assert from 'node:assert/strict';
import { overWater, correctedObs, makeField } from '../public/js/wind.js';
import { boards, windFromCloseHauled } from '../public/js/tactics.js';
import { KN, vec } from '../public/js/geo.js';

test('strøm: vinden mot vannet øker når strømmen går mot vinden', () => {
  const s = { twd: 0, tws: 10, cur: vec(0, 1 * KN) }; // strøm mot nord, vind fra nord
  assert.ok(Math.abs(overWater(s).tws - 11) < 0.001);
  assert.ok(Math.abs(overWater({ ...s, cur: vec(180, 1 * KN) }).tws - 9) < 0.001);
  assert.equal(overWater({ twd: 0, tws: 10 }).tws, 10);
  assert.ok(boards({ ...s, waveH: 0 }).starboard.sog > 0);
});

test('strøm: bidevindskalibrering gir vinden over grunn', () => {
  const cur = vec(90, 1 * KN);
  const wind = windFromCloseHauled(318, 1, 10, 'orc', cur, 3);
  assert.ok(wind >= 0 && wind < 360);
});

test('rettet varsel: avviket ved fyret legges på ved båten, gamle og innlandsmålinger utelates', () => {
  const t = Date.UTC(2027, 4, 1, 10), light = { id: 'SN17000', name: 'Strømtangen', lat: 59.15, lon: 10.83 };
  const series = [{ t, ws: 5, wd: 0 }];
  const points = [{ lat: 59.2, lon: 10.78, series }, { lat: light.lat, lon: light.lon, series }];
  const at = { lat: 59.2, lon: 10.78 };
  const o = correctedObs(points, [{ ...light, t, ws: 8, wd: 0 }], at, t);
  assert.ok(o.tws * KN > 6.5 && o.tws * KN < 8, String(o.tws * KN));
  assert.ok(Math.abs(makeField(points, o).sample(at.lat, at.lon, t).tws - o.tws) < 0.01);
  assert.equal(correctedObs(points, [{ ...light, t: t - 2 * 3600000, ws: 8, wd: 0 }], at, t), null);
  assert.equal(correctedObs(points, [{ ...light, id: 'SN17150', t, ws: 8, wd: 0 }], at, t), null);
  assert.equal(correctedObs(points.slice(0, 1), [{ ...light, t, ws: 8, wd: 0 }], at, t), null);
});
