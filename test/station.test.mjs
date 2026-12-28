import test from 'node:test';
import assert from 'node:assert/strict';
import { latestWind } from '../server.mjs';

test('målestasjoner: nyeste måling per stasjon, uten vind utelates', () => {
  const src = (id, d) => ({ id, name: id, distance: d, geometry: { coordinates: [10.8, 59.2] } });
  const row = (id, time, list) => ({ sourceId: `${id}:0`, referenceTime: time, observations: list.map(([elementId, value]) => ({ elementId, value, timeResolution: 'PT1H' })) });
  const out = latestWind({ data: [src('SN1', 4.24), src('SN2', 9)] }, { data: [
    row('SN1', '2026-12-28T19:00:00Z', [['wind_speed', 5], ['wind_from_direction', 200]]),
    row('SN1', '2026-12-28T20:00:00Z', [['wind_speed', 9], ['wind_from_direction', 240], ['max(wind_speed_of_gust PT1H)', 13]]),
  ] });
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].ws, out[0].wd, out[0].gust, out[0].km, out[0].lat], [9, 240, 13, 4.2, 59.2]);
  assert.deepEqual(latestWind({ data: [] }, null), []);
});
