import test from 'node:test';
import assert from 'node:assert/strict';
import { assess, courseRun } from '../public/js/briefing.js';
import { evaluate } from '../public/js/router.js';
import { makeField, dataGaps } from '../public/js/wind.js';
import { destination, KN } from '../public/js/geo.js';

const T0 = Date.UTC(2027, 4, 1, 10);
const START = [59.0, 10.6];
const leg = (extra = {}) => ({ name: 'B', ok: true, type: 'kryss', seconds: 700, side: 'høyre', gain: 40, longTack: 'styrbord', ...extra });
const run = legs => ({ legs: [legs] });
const five = extra => [run(leg(extra)), ...[1, 2, 3, 4].map(() => run(leg(extra)))];

test('trygg side: ingen anbefaling når ruten bryter dybde, klaring eller varselets slutt', () => {
  for (const flag of ['shallow', 'reducedMargin', 'beyond']) {
    const [res] = assess(five({ [flag]: true }));
    assert.equal(res.safe, null, flag);
    assert.match(res.verdict, /^Ikke vurdert/);
  }
});

test('trygg side: side uten rute er ukjent, og feilede beregninger teller med', () => {
  assert.match(assess(five({ side: null, noRoute: 'venstre' }))[0].verdict, /fant ingen rute på venstre side/);
  const failed = run({ name: 'B', ok: false, reason: 'x' });
  const weak = assess([run(leg()), run(leg()), run(leg()), failed, failed])[0];
  assert.equal(weak.verdict, 'Trolig høyre side (3 av 5)'); // før: «Sikker (3 av 3)»
  assert.equal(assess([run(leg()), run(leg()), failed, failed, failed])[0].safe, null);
});

test('briefing merker legg som går forbi slutten på varselet', () => {
  const field = makeField([{ lat: START[0], lon: START[1], series: [{ t: T0, ws: 8 * KN, wd: 0 }] }]);
  const legs = [{ name: 'Bøye', mark: destination(START, 0, 2000), round: null }];
  const go = until => courseRun({ start: START, legs, field, opts: { polar: 'orc', until }, t0: T0, sides: false })[0];
  assert.equal(go(T0 + 60000).beyond, true);
  assert.equal(go(T0 + 5 * 3600000).beyond, false);
});

test('gammel plan regnet på nytt: jibb koster jibbtapet, ikke slagtapet', () => {
  const field = makeField([{ lat: START[0], lon: START[1], series: [{ t: T0, ws: 8 * KN, wd: 0 }] }]);
  const first = destination(START, 150, 800), path = [first, destination(first, 210, 800)];
  const seconds = gybePenalty => evaluate(START, path, { field, t0: T0, polar: 'orc', tackPenalty: 100, gybePenalty }).seconds;
  assert.ok(Math.abs(seconds(50) - seconds(0) - 50) < 1);
});

test('manglende data oppdages', () => {
  const row = (h, extra) => ({ t: T0 + h * 3600000, ws: 5, wd: 0, ...extra });
  const sea = { series: [row(0, { cs: 0.3, cd: 90 }), row(1, { cs: 0.3, cd: 90 })] };
  const land = { series: [row(0), row(1)] };
  assert.equal(dataGaps([sea], T0, T0 + 1800000).current, 'ok');
  assert.equal(dataGaps([sea], T0, T0 + 1800000).beyond, false);
  assert.equal(dataGaps([sea], T0, T0 + 2 * 3600000).beyond, true);
  assert.equal(dataGaps([land], T0).current, 'none');
  assert.equal(dataGaps([sea, land], T0).current, 'partial');
  assert.equal(dataGaps([], T0), null);
});
