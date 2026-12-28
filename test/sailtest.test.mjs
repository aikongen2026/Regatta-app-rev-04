import test from 'node:test';
import assert from 'node:assert/strict';
import { steady, compare, runStats, tackTimes, toCsv, evaluate, simulated } from '../public/js/sailtest.js';

// 5 min styrbord (kurs 318) og 5 min babord (kurs 42), sann vind fra 000, varselet sier 010
const run = (sail, speed) => ({ sail, samples: Array.from({ length: 600 }, (_, i) => {
  const port = i >= 300, dip = i >= 300 && i < 330 ? 0.7 : 1;
  return [i * 1000, speed * dip, port ? 42 : 318, 10, 8, port ? -1 : 1];
}) });

test('seiltest: utelater innseiling og tiden etter slag', () => {
  assert.equal(steady(run(0, 5).samples).length, 240 + 260);
});
test('seiltest: vindretning fra egne kurser, ikke fra varselet', () => {
  const s = runStats(run(0, 5).samples);
  assert.ok(Math.abs(s.tacks[1].twa - 42) < 0.01 && Math.abs(s.tacks[-1].twa - 42) < 0.01);
  assert.ok(Math.abs(s.tacks[1].vmg - 5 * Math.cos(42 * Math.PI / 180)) < 0.001);
  assert.deepEqual(tackTimes(run(0, 5).samples), [30]);
});
test('seiltest: sammenligning og konklusjon', () => {
  const r = compare([run(0, 5.2), run(1, 5), run(0, 5.2), run(1, 5)]);
  assert.ok(Math.abs(r.diff - 4) < 0.01);
  assert.match(r.verdict, /Tydelig/);
  assert.match(compare([run(0, 5.2), run(1, 5)]).verdict, /to løp/);
  // stort sprik mellom løpene: 2 % i snitt er ikke nok
  assert.match(compare([run(0, 5.3), run(1, 5), run(0, 4.9), run(1, 5)]).verdict, /Ikke sikker/);
  assert.equal(compare([run(0, 5)]).diff, null);
  assert.equal(toCsv({ names: ['A', 'B'], runs: [run(0, 5)] }).split('\r\n').length, 601);
});

test('seiltest: simulatorløp holdes utenfor sammenligningen', () => {
  const real = [run(0, 5.2), run(1, 5)], sim = { ...run(0, 9), demo: true };
  const mixed = evaluate([...real, sim]);
  assert.equal(mixed.excluded, 1);
  assert.ok(Math.abs(mixed.diff - 4) < 0.01);
  const only = evaluate(real.map(r => ({ ...r, demo: true })));
  assert.ok(only.simulator && only.diff === null);
  assert.match(only.verdict, /sier ingenting/);
  // eldre løp uten merke: 7 s mellom punktene er simulator, 1 s er GPS
  assert.ok(simulated({ samples: run(0, 5).samples.map((s, i) => [i * 7000, ...s.slice(1)]) }));
  assert.ok(!simulated(run(0, 5)));
});
