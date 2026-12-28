import test from 'node:test';
import assert from 'node:assert/strict';
import { manoeuvres, lossSummary } from '../public/js/racelog.js';
import { nextLeg } from '../public/js/briefing.js';
import { mustBeat, parseRivals } from '../public/js/tactics.js';
import { KN } from '../public/js/geo.js';

const base = { lat: 59.2, lon: 10.7, twd: 0, tws: 10, ce: 0, cn: 0, leg: 1, mark: 'Bøye 1' };
// Halsskifte ved 100 s; halv fart i 20 s = 10 s tap
const sail = (a, b, twd = 0, step = 1) => Array.from({ length: 200 / step }, (_, i) => {
  const t = i * step, slow = t >= 100 && t < 120;
  return { ...base, twd, t: t * 1000, cog: t < 100 ? a : b, sog: (slow ? 2.5 : 5) * KN };
});

test('slagtap: måles i sekunder, også når varslet vindretning er feil', () => {
  for (const twd of [0, 15]) {
    const [m, ...rest] = manoeuvres(sail(318, 42, twd));
    assert.equal(rest.length, 0);
    assert.equal(m.type, 'slag');
    assert.ok(Math.abs(m.loss - 10) < 1.5, String(m.loss));
  }
  const [g] = manoeuvres(sail(210, 150));
  assert.equal(g.type, 'jibb');
  assert.ok(Math.abs(g.loss - 10) < 1.5);
});

test('slagtap: rundinger og hull i loggen teller ikke', () => {
  assert.equal(manoeuvres(sail(42, 210)).length, 0);
  assert.equal(manoeuvres(sail(318, 42).filter(p => p.t < 101000 || p.t > 129000)).length, 0);
  assert.deepEqual(lossSummary([{ type: 'slag', loss: 8 }, { type: 'slag', loss: 30 }, { type: 'slag', loss: 12 }]), { slag: { n: 3, seconds: 12 }, jibb: null });
});

test('neste legg: halser, legg-type og tilsynelatende vind', () => {
  const mark = [59.2, 10.7], east = [59.2, 10.75], north = [59.25, 10.7], south = [59.15, 10.7];
  const reach = nextLeg({ mark, next: east, wind: { twd: 0, tws: 10 } }); // østover i nordavind
  assert.equal(reach.type, 'slør');
  assert.equal(reach.side, 'babord');
  assert.ok(reach.awa > 40 && reach.awa < 90);
  assert.equal(nextLeg({ mark, next: north, wind: { twd: 0, tws: 10 } }).type, 'kryss');
  assert.match(nextLeg({ mark, next: north, wind: { twd: 20, tws: 10 } }).text, /lengst på styrbord/);
  const run = nextLeg({ mark, next: south, wind: { twd: 5, tws: 10 } });
  assert.equal(run.type, 'lens');
  assert.match(run.text, /Spinnaker/);
});

test('korrigert tid: fortegn og innlesing av konkurrenter', () => {
  assert.ok(Math.abs(mustBeat(0.9831, 0.95, 3600) - 125.4) < 0.5);
  assert.ok(mustBeat(0.9831, 1.02, 3600) < 0);
  assert.deepEqual(parseRivals('Båt A 0,985\n\nElan 33; 1.012\nuten tall'), [{ name: 'Båt A', factor: 0.985 }, { name: 'Elan 33', factor: 1.012 }]);
});
