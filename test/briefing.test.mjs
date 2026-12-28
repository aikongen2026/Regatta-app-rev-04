import test from 'node:test';
import assert from 'node:assert/strict';
import { courseRun, assess, shifted, altField, modelGap, sailAdvice, SCENARIOS, secondModelUrl, addSecond } from '../public/js/briefing.js';
import { makeField } from '../public/js/wind.js';
import { destination, KN } from '../public/js/geo.js';

const T0 = Date.UTC(2027, 4, 1, 10);
const START = [59.0, 10.6];
const north = destination(START, 0, 2000);
const series = (twd, ktn, extra = {}) => [{ t: T0, ws: ktn * KN, wd: twd, ...extra }];
const field = (twd, ktn) => makeField([{ lat: START[0], lon: START[1], series: series(twd, ktn) }]);
const legs = [{ name: 'Bøye 1', mark: north, round: null }, { name: 'Mål', mark: START, round: null }];
const course = f => courseRun({ start: START, legs, field: f, opts: { polar: 'orc' }, t0: T0 });

test('briefing: kryss opp og lens ned med slag, seil og tider', () => {
  const [up, down] = course(field(0, 8));
  assert.equal(up.type, 'kryss');
  assert.equal(down.type, 'lens');
  assert.ok(up.tacks >= 1 && down.tacks === 0 && up.seconds > 600 && down.eta > up.eta);
  assert.match(up.sail, /23,81/);
  assert.match(down.sail, /Spinnaker/);
  assert.equal(up.side, 'likt'); // lik vind overalt: ingen side lønner seg
});

test('briefing: lengste bord peker nærmest merket', () => {
  assert.equal(course(field(20, 8))[0].longTack, 'styrbord');
  assert.equal(course(field(340, 8))[0].longTack, 'babord');
});

test('briefing: mer vind på høyre side gjør høyre side raskest', () => {
  const uneven = makeField([
    { lat: START[0] + 0.009, lon: START[1] - 0.015, series: series(0, 5) },
    { lat: START[0] + 0.009, lon: START[1] + 0.015, series: series(0, 13) },
  ]);
  const up = course(uneven)[0];
  assert.equal(up.side, 'høyre');
  assert.ok(up.gain > 15);
});

test('briefing: samlet vurdering av scenariene', () => {
  const leg = side => ({ name: 'B', ok: true, type: 'kryss', seconds: 700, side, gain: side === 'likt' ? 0 : 40, longTack: 'styrbord' });
  const runs = sides => sides.map(s => ({ legs: [leg(s)] }));
  assert.equal(assess(runs(['høyre', 'høyre', 'høyre', 'høyre', 'likt']))[0].verdict, 'Sikker: høyre side (4 av 5)');
  assert.equal(assess(runs(['venstre', 'venstre', 'venstre', 'likt', 'likt']))[0].safe, 'venstre');
  assert.match(assess(runs(['høyre', 'venstre', 'høyre', 'likt', 'likt']))[0].verdict, /midten/);
  assert.match(assess(runs(['likt', 'likt', 'likt', 'likt', 'høyre']))[0].verdict, /^Likt/);
  assert.equal(SCENARIOS.length, 5);
  // bare én beregning har sidevalg: ingen vurdering
  const few = [{ legs: [leg('høyre')] }, ...[1, 2, 3].map(() => ({ legs: [leg(null)] }))];
  assert.equal(assess(few)[0].safe, null);
  assert.equal(assess([{ legs: [{ ...leg('høyre'), type: 'slør' }] }, { legs: [leg('høyre')] }])[0].verdict, 'Ingen sidevalg');
});

test('to modeller: avvik og eget vindfelt', () => {
  const points = [{ lat: START[0], lon: START[1], series: series(350, 10), alt: series(20, 17) }];
  const gap = modelGap(points, ...START, T0);
  assert.ok(Math.abs(gap.twd - 30) < 0.01 && gap.disagree);
  assert.ok(Math.abs(altField(points).sample(...START, T0).tws - 17) < 0.01);
  assert.equal(modelGap(points, ...START, T0 + 10 * 3600000), null);
  assert.equal(modelGap([{ ...points[0], alt: undefined }], ...START, T0), null);
  assert.ok(Math.abs(shifted(field(0, 10), { twd: -10, factor: 1.2 }).sample(...START, T0).twd - 350) < 0.01);
  assert.equal(sailAdvice('kryss', 40, 16, 'orc'), 'Genoa 20,92');
});

test('modell 2 hentet i appen: flere punkter, samme tidsrom, strøm følger med', () => {
  const point = lat => ({ lat, lon: 10.7, series: [{ t: T0, ws: 5, wd: 0, cs: 0.4, cd: 90 }, { t: T0 + 3600000, ws: 5, wd: 0, cs: 0.4, cd: 90 }] });
  const points = [point(59.1), point(59.2)];
  assert.match(secondModelUrl(points), /latitude=59\.100,59\.200&.*models=icon_seamless/);
  const hourly = { time: [T0, T0 + 3600000, T0 + 9 * 3600000].map(t => t / 1000), wind_speed_10m: [7, null, 9], wind_direction_10m: [20, 30, 40], wind_gusts_10m: [9, 9, 9] };
  addSecond(points, [{ hourly }, { hourly }]);
  assert.deepEqual(points[1].alt.map(r => [r.ws, r.cs]), [[7, 0.4]]);
  assert.equal(addSecond([point(59)], { error: true })[0].alt, undefined);
});
