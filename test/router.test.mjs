import { autoLayout, momentOf } from '../public/js/crew.js';
import { crewPolar, crewMoment, powerOf, REF } from '../public/js/crewpolar.js';
import { fitImage } from '../public/js/georef.js';
import { readCourseImage, SCHEMA } from '../courseimage.mjs';
import { toLines } from '../public/js/pdftext.js';
import { readCourse, warningFor, AI_PROMPT } from '../public/js/coursetext.js';
import { isPublic, pageText } from '../server.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { route, plan } from '../public/js/router.js';
import { makeField } from '../public/js/wind.js';
import { makeLand } from '../public/js/land.js';
import { polarAt, POLARS } from '../public/js/polar.js';
import { destination, distance, angDiff, KN } from '../public/js/geo.js';
import { boards, onLayline, startInfo, passedMark, windTrend } from '../public/js/tactics.js';
import { parsePair } from '../public/js/io.js';
import { roundingPoints, trackRounding, arcOf } from '../public/js/rounding.js';
import { bearing as bearingTo } from '../public/js/geo.js';
import { makeShadow, adjustField, observedShift } from '../public/js/shadow.js';

const T0 = Date.UTC(2027, 4, 1, 10);
const START = [59.0, 10.6]; // åpent vann uten landdata i testene
const steady = (twd, ktn, extra = {}) =>
  makeField([{ lat: START[0], lon: START[1], series: [{ t: T0, ws: ktn * KN, wd: twd, ...extra }] }]);
const run = (to, field, opts = {}) => route(START, to, { field, t0: T0, ...opts });

test('polaren treffer sertifikatet', () => {
  assert.equal(polarAt('orc', 10).speed(90), 6.57);
  assert.equal(polarAt('orc', 16).speed(135), 7.45);
  assert.ok(Math.abs(polarAt('orc', 10).beatSpeed - 4.41 / Math.cos((38.8 * Math.PI) / 180)) < 1e-9);
  assert.equal(polarAt('orc', 10).speed(20), 0);
});

test('halvvind seiles rett uten manøvre, med riktig ETA', () => {
  const mark = destination(START, 90, 1852);
  const r = run(mark, steady(0, 10));
  assert.ok(r.ok);
  assert.equal(r.maneuvers.length, 0);
  assert.ok(Math.abs(r.seconds - 3600 / 6.57) < 8, `${r.seconds}`);
});

test('kryss: ett slag, ETA som VMG, ingen kurs i no-go', () => {
  const mark = destination(START, 0, 1852);
  const r = run(mark, steady(0, 10));
  assert.equal(r.maneuvers.filter(m => m.type === 'SLÅ').length, 1, JSON.stringify(r.maneuvers));
  const ideal = 3600 / 4.41;
  assert.ok(r.seconds > ideal && r.seconds < ideal * 1.04, `${r.seconds} mot ${ideal}`);
  for (const p of r.points.slice(1)) assert.ok(Math.abs(p.twa) >= 37);
});

test('plattlens løses med jibb', () => {
  const r = run(destination(START, 180, 1852), steady(0, 10));
  assert.equal(r.maneuvers.filter(m => m.type === 'JIBB').length, 1, JSON.stringify(r.maneuvers));
  assert.ok(r.seconds < (3600 / 4.94) * 1.04);
});

test('tvunget bord gir riktig halser', () => {
  const mark = destination(START, 10, 1500);
  assert.equal(run(mark, steady(0, 10), { firstTack: 1 }).tack, 1);
  assert.equal(run(mark, steady(0, 10), { firstTack: -1 }).tack, -1);
});

test('strøm tvers: styrer opp mot strømmen og holder linjen', () => {
  const mark = destination(START, 90, 1852);
  const r = run(mark, steady(0, 10, { cs: 1 * KN, cd: 180 }));
  assert.ok(angDiff(r.heading, 90) < -5, `styrt ${r.heading}`);
  assert.ok(Math.abs(angDiff(r.cog, 90)) < 2, `over grunn ${r.cog}`);
});

test('vindskift utnyttes: seiler først på bordet som får løft', () => {
  // Vinden dreier fra 340 til 020 underveis
  const field = makeField([{ lat: 59, lon: 10.6, series: [{ t: T0, ws: 10 * KN, wd: 340 }, { t: T0 + 1800e3, ws: 10 * KN, wd: 20 }] }]);
  const mark = destination(START, 0, 3000);
  const port = run(mark, field, { firstTack: -1 }), starboard = run(mark, field, { firstTack: 1 });
  const best = run(mark, field);
  assert.ok(best.seconds <= Math.min(port.seconds, starboard.seconds) + 5);
  // Vinden dreier mot høyre: babord halser først (mot høyre side) skal vinne
  assert.ok(starboard.seconds - port.seconds > 15, `${port.seconds} ${starboard.seconds}`);
  assert.equal(best.tack, -1);
});

test('stabil plan beholdes ved små endringer', () => {
  const mark = destination(START, 0, 1852);
  const first = run(mark, steady(0, 10));
  const again = plan(START, mark, { field: steady(1, 10), t0: T0, tack: first.tack }, first);
  assert.equal(again.tack, first.tack);
});

const coast = makeLand(JSON.parse(readFileSync(new URL('../public/data/coast.json', import.meta.url), 'utf8')));

test('landdata: kjenner sjø og land ved Hankø', () => {
  assert.equal(coast.isLand([59.1, 10.6]), false); // ytre Hvaler/fjorden
  assert.equal(coast.isLand([59.215, 10.79]), true); // på land ved Hankø
});

test('ruten går aldri over land', () => {
  const from = [59.2015, 10.7663], to = [59.2300, 10.8200];
  const field = makeField([{ lat: from[0], lon: from[1], series: [{ t: T0, ws: 5, wd: 200 }] }]);
  const r = route(from, to, { field, t0: T0, land: coast });
  if (!r.ok) return; // lukket farvann er et gyldig svar
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1], b = r.points[i];
    assert.ok(coast.clear([a.lat, a.lon], [b.lat, b.lon], 0), `strekk ${i} krysser land`);
  }
});

test('layline: varsler først når det andre bordet når merket', () => {
  const sample = { twd: 0, tws: 10, cur: [0, 0] };
  const mark = destination(START, 0, 1000);
  // Styrbord halser går mot NV. Babord layline peiler 039 mot merket.
  assert.equal(onLayline(destination(mark, 210, 700), mark, sample, 'orc', 1), false);
  assert.equal(onLayline(destination(mark, 225, 700), mark, sample, 'orc', 1), true);
  assert.equal(onLayline(destination(mark, 135, 700), mark, sample, 'orc', -1), true);
});

test('startlinje: favorisert ende, avstand og tid', () => {
  const pin = START, boat = destination(START, 90, 200);
  const pos = destination(destination(START, 90, 100), 180, 60);
  const s = startInfo({ pos, pin, boat, twd: 20, sog: 3, cog: 0, course: 0 });
  assert.equal(s.favoured, 'båt');
  assert.ok(Math.abs(s.biasDeg - 20) < 1);
  assert.ok(Math.abs(s.side + 60) < 1 && Math.abs(s.timeToLine - 20) < 1);
});

test('merkepassering og koordinattolking', () => {
  const mark = destination(START, 0, 200), state = {};
  assert.equal(passedMark(START, mark, 40, state), false);
  assert.equal(passedMark(destination(mark, 90, 60), mark, 40, state), false);
  assert.equal(passedMark(destination(mark, 90, 100), mark, 40, state), true);
  assert.deepEqual(parsePair('59,2051 10,7912'), [59.2051, 10.7912]);
  const dm = parsePair('59 12.306 N 10 47.472 E');
  assert.ok(distance(dm, [59.2051, 10.7912]) < 2);
  assert.equal(parsePair('Hankø 2027'), null);
});

test('vindtrend: dreining mot høyre over nord', () => {
  const log = Array.from({ length: 61 }, (_, i) => ({ t: T0 + i * 10000, twd: (355 + i / 6) % 360 }));
  const tr = windTrend(log);
  assert.ok(Math.abs(tr.slope - 10) < 0.2 && tr.swing < 1, JSON.stringify(tr));
});

const chart = makeLand(
  JSON.parse(readFileSync(new URL('../public/data/coast.json', import.meta.url), 'utf8')),
  JSON.parse(readFileSync(new URL('../public/data/depth.json', import.meta.url), 'utf8')),
);

test('dybder: ruten går utenom grunt vann', () => {
  // Kunstig grunne på tvers av kursen
  const at = (brg, m) => destination(START, brg, m).map(v => Math.round(v * 1e5));
  const corner = [destination(destination(START, 90, 900), 0, 250), destination(destination(START, 90, 1100), 0, 250),
    destination(destination(START, 90, 1100), 180, 250), destination(destination(START, 90, 900), 180, 250)];
  let pa = 0, po = 0;
  const ring = [...corner, corner[0]].flatMap(([la, lo]) => {
    const a = Math.round(la * 1e5), o = Math.round(lo * 1e5), d = [a - pa, o - po];
    pa = a; po = o;
    return d;
  });
  const reef = makeLand({ bbox: [58.9, 10.4, 59.1, 10.8], scale: 1e5, lines: [] }, { lines: [ring], points: [] });
  assert.equal(reef.isShallow(destination(START, 90, 1000)), true);
  assert.equal(reef.isShallow(START), false);
  const r = run(destination(START, 90, 2000), steady(0, 10), { land: reef });
  assert.ok(r.ok && !r.shallow);
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1], b = r.points[i];
    assert.ok(reef.clear([a.lat, a.lon], [b.lat, b.lon]), 'krysser grunnen');
  }
});

test('dybder: kartdataene dekker Hankø', () => {
  assert.equal(chart.hasDepth, true);
  let shallow = 0;
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) if (chart.isShallow([59.17 + i * 0.001, 10.73 + j * 0.002])) shallow++;
  assert.ok(shallow > 30 && shallow < 1200, `${shallow}`);
});

test('vindskygge: svakere vind i le av land, full vind på lo side', () => {
  const j = f => JSON.parse(readFileSync(new URL('../public/data/' + f, import.meta.url)));
  const shadow = makeShadow(makeLand(j('coast.json'), j('depth.json')));
  assert.equal(shadow([59.19, 10.745], 237), 1); // åpent vann
  const land = { covers: () => true, clear: (p, q) => q[1] >= 10 - 0.002 }; // kyst 114 m mot vest
  const lee = makeShadow(land)([59, 10], 270);
  assert.ok(lee < 0.8 && lee >= 0.6, String(lee));
  assert.equal(makeShadow(land)([59, 10], 90), 1);
});

test('observert skift dreier vinden og dør ut', () => {
  assert.equal(observedShift(0, 3, 1), null);
  assert.equal(observedShift(0, 40, 1), null);
  assert.deepEqual(observedShift(0, 10, -1), { t: 0, deg: -10 });
  const base = { sample: () => ({ tws: 5, twd: 200 }) };
  const f = adjustField(base, { shift: { t: 0, deg: 10 } });
  assert.equal(f.sample(0, 0, 0).twd, 210);
  assert.ok(f.sample(0, 0, 30 * 60000).twd < 200.1);
});

test('runding går rundt bøyen på valgt side, uansett hvilken vei banen svinger', () => {
  const mark = [59.2, 10.7];
  for (const inn of [0, 70, 180, 250]) for (const ut of [20, 60, 90, 150, 180, 210, 300]) for (const side of ['port', 'starboard']) {
    const prev = destination(mark, inn + 180, 500), next = destination(mark, inn + ut, 500);
    const { s, sweep } = arcOf(prev, mark, next, side);
    const pts = roundingPoints(prev, mark, next, side);
    // Seil: inn mot første punkt, så buen
    const way = [destination(pts[0], inn + 180, 150), destination(pts[0], inn + 180, 60), ...pts];
    const state = {};
    const hit = way.findIndex(p => trackRounding(state, p, prev, mark, next, side));
    const id = `inn ${inn} ut ${ut} ${side}`;
    assert.ok(hit >= 0, id);
    assert.ok(state.done >= sweep / 2, id);
    // Alle punktene i buen går samme vei rundt
    for (let i = 1; i < pts.length; i++) assert.ok(angDiff(bearingTo(mark, pts[i]), bearingTo(mark, pts[i - 1])) * s > 0, id);
    // Motsatt side teller ikke
    const feil = {}, other = side === 'port' ? 'starboard' : 'port';
    const wrong = roundingPoints(prev, mark, next, other);
    if (sweep > 100 && sweep < 260) assert.ok(![destination(wrong[0], inn + 180, 60), ...wrong].some(p => trackRounding(feil, p, prev, mark, next, side)), id + ' feil side');
  }
});

test('halvferdig runding: bare punktene foran båten står igjen', () => {
  const mark = [59.2, 10.7], prev = destination(mark, 180, 500), next = destination(mark, 90, 500);
  const all = roundingPoints(prev, mark, next, 'port');
  assert.ok(all.length >= 5); // babord mens banen går til høyre = nesten hel sirkel
  assert.ok(roundingPoints(prev, mark, next, 'port', 100).length < all.length);
});

test('banen leses fra tekst med koordinater', () => {
  const { marks, courses } = readCourse(`Seilingsbestemmelser 2027
Start  N 59° 51,000' Ø 010° 39,000'
Merke 1: 59°52.500'N 010°40.200'E (babord)
2 Langøyene 59 51 30 N, 10 43 12 E
Merke 3  59°51'45"N 10°41'10"E styrbord
Mål 59.85100, 10.65100
Varselskudd kl 11 00, start 12 00
Bane 1: Start - 1 - 3 (sb) - Mål
Bane 2: Start - 1 - 9 - Mål`);
  assert.equal(marks.length, 5);
  const by = n => marks.find(m => m.name.startsWith(n));
  assert.ok(Math.abs(by('Start').lat - 59.85) < 1e-6 && Math.abs(by('Start').lon - 10.65) < 1e-6);
  assert.equal(by('Merke 1').side, 'port');
  assert.equal(by('Merke 3').side, 'starboard');
  assert.ok(Math.abs(by('Merke 3').lat - (59 + 51.75 / 60)) < 1e-6);
  assert.equal(by('Mål').lon, 10.651);
  assert.deepEqual(courses[0].points.map(p => p.side), [undefined, 'port', 'starboard', undefined]);
  assert.deepEqual(courses[1].missing, ['9']);
  assert.equal(readCourse('Start 12 00 10 30, resultat 1 23 4 56').marks.length, 0);
});

test('henting av nettside slipper ikke inn til interne adresser', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(isPublic(ip), false, ip);
  assert.equal(isPublic('93.184.216.34'), true);
  for (const url of ['http://127.0.0.1/', 'http://[::1]/', 'file:///etc/passwd', 'http://localhost/', 'http://2130706433/']) await assert.rejects(pageText(url), url);
});

test('laylines regner med samme ytelse og sjø som ruten', () => {
  const s = { twd: 0, tws: 12, cur: [0, 0] };
  const flat = boards(s, 'orc', true), slow = boards(s, 'orc', true, 0.8), waves = boards({ ...s, waveH: 1.5, waveFrom: 0 }, 'orc', true);
  assert.ok(Math.abs(slow.port.sog / flat.port.sog - 0.8) < 1e-9);
  assert.ok(waves.port.sog < flat.port.sog * 0.95);
  // med strøm endrer lavere fart selve linjen
  const c = { ...s, cur: [0.5, 0] };
  assert.ok(Math.abs(boards(c, 'orc', true).port.cog - boards(c, 'orc', true, 0.7).port.cog) > 1);
});

test('mannskap: regnet fra ORC-sertifikatene', () => {
  assert.ok(Math.abs(crewMoment(REF.orc) - 570) < 2);
  const same = (a, b) => [a.beatVMG, a.runVMG, a.beatAngle, a.gybeAngle, ...a.rows].flat().every((v, i) => Math.abs(v - [b.beatVMG, b.runVMG, b.beatAngle, b.gybeAngle, ...b.rows].flat()[i]) < 1e-9);
  assert.ok(same(crewPolar('orc', REF.orc), POLARS.orc));
  // DH-mannskap på full polar skal gi DH-sertifikatet, og omvendt
  assert.ok(same(crewPolar('orc', REF.doublehanded), POLARS.doublehanded));
  assert.ok(same(crewPolar('doublehanded', REF.doublehanded), POLARS.doublehanded));
  const vmg = (n, kn) => { const p = polarAt(crewPolar('orc', { n, kg: 85, cockpit: 1 }), kn); return p.beatSpeed * Math.cos(p.beat * Math.PI / 180); };
  assert.ok(vmg(7, 5) < vmg(4, 5));   // lite vind: tyngre er tregere
  assert.ok(vmg(7, 18) > vmg(6, 18) && vmg(6, 18) > vmg(4, 18)); // frisk kryss
  assert.ok(crewMoment({ n: 6, kg: 85, cockpit: 2 }) < crewMoment({ n: 6, kg: 85, cockpit: 1 }));
  assert.ok(powerOf(4, 45) === 0 && powerOf(18, 45) === 1 && powerOf(18, 160) < 0.3);
});

test('mannskap: plassering', () => {
  for (const n of [1, 2, 5, 7, 10]) for (const cockpit of [1, 2]) for (const twa of [45, 160]) for (const tws of [4, 9, 20]) {
    const { people } = autoLayout(n, cockpit, twa, tws, tws / 20);
    assert.equal(people.length, n);
    assert.ok(people.every(p => p.y > 0.05 && p.y < 0.95 && Math.abs(p.s) <= 1));
  }
  const full = autoLayout(6, 1, 45, 20, 1).people;
  assert.ok(Math.abs(momentOf(full.map(p => ({ ...p, s: 1 })), 85, 1) - crewMoment({ n: 6, kg: 85, cockpit: 1 })) < 40);
});

test('bilde legges på kartet fra to punkter, også rotert', () => {
  const at = fitImage([{ x: 100, y: 500, lat: 59.80, lon: 10.60 }, { x: 900, y: 500, lat: 59.80, lon: 10.70 }]);
  const [lat, lon] = at(500, 500);
  assert.ok(Math.abs(lat - 59.80) < 1e-4 && Math.abs(lon - 10.65) < 1e-6);
  assert.ok(at(500, 100)[0] > 59.81 && Math.abs(at(500, 100)[1] - 10.65) < 1e-6); // opp i bildet er nord
  const turned = fitImage([{ x: 0, y: 0, lat: 59.80, lon: 10.60 }, { x: 0, y: 800, lat: 59.80, lon: 10.70 }]);
  assert.ok(Math.abs(turned(0, 400)[1] - 10.65) < 1e-6);
  assert.equal(fitImage([{ x: 10, y: 10, lat: 59.8, lon: 10.6 }, { x: 15, y: 10, lat: 59.8, lon: 10.7 }]), null);
});

test('bildelesing krever oppsett, riktig kode og et bilde', async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]).toString('base64');
  const ask = async () => ({ marks: [], courses: [], notes: 'ok' });
  const before = { key: process.env.ANTHROPIC_API_KEY, code: process.env.COURSE_CODE, limit: process.env.COURSE_DAILY_LIMIT };
  try {
    delete process.env.ANTHROPIC_API_KEY;
    await assert.rejects(readCourseImage({ code: 'x', image: jpeg }, ask), { status: 503 });
    Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-bare-lokalt', COURSE_CODE: 'testkode', COURSE_DAILY_LIMIT: '1' });
    await assert.rejects(readCourseImage({ code: 'feil', image: jpeg }, ask), { status: 401 });
    await assert.rejects(readCourseImage({ code: 'testkode', image: 'aGVp' }, ask), { status: 400 });
    assert.equal((await readCourseImage({ code: 'testkode', image: jpeg }, ask)).notes, 'ok');
    await assert.rejects(readCourseImage({ code: 'testkode', image: jpeg }, ask), { status: 429 });
  } finally {
    for (const [name, value] of [['ANTHROPIC_API_KEY', before.key], ['COURSE_CODE', before.code], ['COURSE_DAILY_LIMIT', before.limit]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
  assert.equal(SCHEMA.additionalProperties, false);
});

test('PDF-tekst og svar fra en AI-chat blir til en bane', () => {
  const at = (str, x, y) => ({ str, width: str.length * 5, transform: [1, 0, 0, 1, x, y] });
  const text = toLines([at('59°52,500\'N', 120, 700), at('Merke 1', 40, 701), at('010°40,200\'E', 220, 700), at('Start 59.85000, 10.65000', 40, 720)]);
  assert.deepEqual(readCourse(text).marks.map(m => m.name), ['Start', 'Merke 1']);
  const reply = '```\n**Start** 59.84000, 10.62000 (anslått)\nMerke 1 59.87000, 10.66000 babord\nMål 59.84100, 10.62100\n**Bane 1:** Start - 1 (sb) - Mål\n```';
  const { marks, courses } = readCourse(reply);
  assert.deepEqual(marks.map(m => m.name), ['Start', 'Merke 1', 'Mål']);
  assert.deepEqual(courses[0].points.map(p => p.side), [undefined, 'starboard', undefined]);
  assert.ok(warningFor(reply).length > 0);
  assert.equal(readCourse(AI_PROMPT).marks.length, 0);
});
