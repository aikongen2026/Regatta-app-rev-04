import test from 'node:test';
import assert from 'node:assert/strict';
import { derive, analyse, logCsv } from '../public/js/racelog.js';
import { polarAt } from '../public/js/polar.js';
import { vec, KN } from '../public/js/geo.js';

const base = { lat: 59.2, lon: 10.7, twd: 0, tws: 10, ce: 0, cn: 0, leg: 1, mark: 'Bøye 1', polar: 'orc', heel: 12 };

test('logg: strøm trekkes fra farten', () => {
  const water = vec(90, 5 * KN);
  const d = derive({ ...base, sog: Math.hypot(water[0], 1 * KN), cog: Math.atan2(water[0], 1 * KN) * 180 / Math.PI, cn: 1 * KN });
  assert.ok(Math.abs(d.stw - 5) < 0.001 && Math.abs(d.hdg - 90) < 0.001);
});

// 5 min styrbord (318°) og 5 min babord (42°) i 90 % av polarfart. Sann vind fra 000, varselet sier 015.
const speed = polarAt('orc', 10).target(42) * 0.9;
const beat = Array.from({ length: 600 }, (_, i) => ({ ...base, t: i * 1000, twd: 15, cog: i < 300 ? 318 : 42, sog: speed * KN }));

test('logg: prosent av polar per bein og hals, vindretning fra egne kurser', () => {
  const { legs, totals } = analyse(beat);
  assert.equal(legs.length, 1);
  const leg = legs[0];
  assert.equal(leg.type, 'kryss');
  assert.equal(leg.name, 'Til Bøye 1');
  assert.ok(leg.own && Math.abs(leg.shift + 15) < 0.01);
  for (const side of ['port', 'stb', 'all']) assert.ok(Math.abs(leg[side].pct - 90) < 0.01, side);
  assert.ok(leg.all.vmg < 92 && leg.all.vmg > 80);
  assert.equal(leg.heel, 12);
  assert.ok(Math.abs(leg.minutes - 9) < 0.1); // første 30 s og 30 s etter slaget er utelatt
  assert.equal(totals.length, 1);
});

test('logg: ingen VMG-prosent når beinet seiles på én hals', () => {
  const leg = analyse(beat.slice(0, 300)).legs[0];
  assert.equal(leg.all.vmg, null);
  assert.ok(leg.all.pct > 0);
});

test('logg: tiden før start og uten vind utelates', () => {
  assert.equal(analyse(beat.map(p => ({ ...p, pre: true }))).legs.length, 0);
  assert.equal(analyse(beat.map(p => ({ ...p, twd: null }))).legs.length, 0);
  assert.equal(analyse([]).legs.length, 0);
});

test('logg: CSV har en linje per punkt', () => {
  const lines = logCsv(beat.slice(0, 3)).split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[1], /"Bøye 1"/);
});
