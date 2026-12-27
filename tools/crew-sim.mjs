// Simulerer 4-7 mann på en fast bane med konstant vind, strøm og bølger. Skriver en rapport (markdown).
// Tiden på hvert legg er eksakt beste kombinasjon av to kurser (ikke rutesøk, så små forskjeller er reelle i modellen).
import { polarAt, waveFactor } from '../public/js/polar.js';
import { crewPolar, powerOf, crewMoment } from '../public/js/crewpolar.js';
import { autoLayout } from '../public/js/crew.js';

const KN = 0.514444, RAD = Math.PI / 180, NM = 1852, KG = 85;
const WINDS = [3, 5, 7, 10], CREWS = [4, 5, 6, 7], CURRENT = 0.3 * KN, WAVE = 0.5, TACK = 12, GYBE = 8;
// [navn, retning (vind fra 000°), nautiske mil]
const LEGS = [['Kryss', 0, 1.5], ['Slør', 250, 1.0], ['Lens/slør', 141, 1.5], ['Kryss', 0, 1.5], ['Lens', 180, 1.5]];
LEGS[2][2] = Math.hypot(Math.sin(250 * RAD), 1.5 + Math.cos(250 * RAD)); // tilbake til start

function legTime(polar, ms, bearing, dist) {
  const p = polarAt(polar, ms / KN), list = [];
  for (let h = 0; h < 360; h += 0.5) {
    const twa = ((h + 180) % 360) - 180;
    const v = p.speed(twa) * KN * waveFactor(h, { waveH: WAVE, waveFrom: 0 });
    if (v > 0.01) list.push([v * Math.sin(h * RAD) + CURRENT, v * Math.cos(h * RAD), h, twa]);
  }
  const dx = Math.sin(bearing * RAD), dy = Math.cos(bearing * RAD), D = dist * NM;
  let top = { t: Infinity };
  for (let i = 0; i < list.length; i++) {
    const [ax, ay] = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const [bx, by] = list[j], det = ax * by - ay * bx;
      if (Math.abs(det) < 1e-6) continue;
      const t1 = (D * (dx * by - dy * bx)) / det, t2 = (D * (ax * dy - ay * dx)) / det;
      if (t1 >= 0 && t2 >= 0 && t1 + t2 < top.t) top = { t: t1 + t2, t1, t2, a: list[i], b: list[j] };
    }
  }
  // ett slag eller en jibb når leggen må seiles på begge halser
  const two = top.t1 > 15 && top.t2 > 15 && top.a[3] * top.b[3] < 0;
  return top.t + (two ? (Math.abs(top.a[3]) < 90 ? TACK : GYBE) : 0);
}

const clock = s => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const num = (v, d = 1) => v.toFixed(d).replace('.', ',');
const total = (cfg, ms) => {
  const polar = cfg ? crewPolar('orc', cfg) : 'orc';
  const legs = LEGS.map(([, b, d]) => legTime(polar, ms, b, d));
  return { legs, sum: legs.reduce((a, b) => a + b, 0) };
};
const cfgOf = (n, cockpit) => ({ n, kg: KG, cockpit });

const out = [];
const say = (...l) => out.push(...l);
say('# Mannskapssimulering – Late NOR 6263', '',
  `Vind fra 000°, konstant. Strøm 0,3 kn mot 090°. Bølger 0,5 m fra 000°. ${KG} kg per person. Spinnaker.`,
  `Bane (${num(LEGS.reduce((s, l) => s + l[2], 0), 2)} nm): ${LEGS.map(([n, b, d]) => `${n} ${num(d, 2)} nm (${String(b).padStart(3, '0')}°)`).join(' → ')}.`,
  'Slag 12 s og jibb 8 s, likt for alle antall.',
  'Farten bygger på Lates to ORC-sertifikater: double handed (170 kg) og fullt mannskap (415 kg), og ORCs formel for mannskapets rettende moment. Under 415 kg interpoleres det mellom dem. Over 415 kg er effekten forlenget med 70 % av stigningen, som er en antakelse.', '');

for (const cockpit of [1, 2]) {
  say(`## Banetid, rormann + ${cockpit} i cockpit`, '', `| Vind m/s | ${CREWS.map(n => `${n} mann (${n * KG} kg)`).join(' | ')} | Raskest |`, `|---|${CREWS.map(() => '---').join('|')}|---|`);
  for (const w of WINDS) {
    const times = CREWS.map(n => total(cfgOf(n, cockpit), w).sum), min = Math.min(...times);
    say(`| ${w} | ${times.map(t => `${clock(t)}${t - min >= 0.5 ? ` (+${Math.round(t - min)} s)` : ''}`).join(' | ')} | **${CREWS[times.indexOf(min)]}** |`);
  }
  say('');
}

say('## Tid per legg, rormann + 1 i cockpit', '');
for (const w of WINDS) {
  say(`### ${w} m/s`, '', `| Mann | ${LEGS.map((l, i) => `${i + 1}. ${l[0]}`).join(' | ')} | Sum |`, `|---|${LEGS.map(() => '---').join('|')}|---|`);
  for (const n of CREWS) { const r = total(cfgOf(n, 1), w); say(`| ${n} | ${r.legs.map(clock).join(' | ')} | ${clock(r.sum)} |`); }
  say('');
}

say('## Plassering (rormann + 1 i cockpit)', '',
  'Raskest er alltid alle så langt ute de kan. Kolonnene «Halvveis ute» og «Midt i båten» viser tapet når vekten sitter lenger inn. Frem/akter og le-krengning i lite vind er vanlig seilpraksis, ikke beregnet.', '');
for (const [name, twa] of [['Kryss', 42], ['Slør', 100], ['Lens', 160]]) {
  say(`### ${name}`, '', '| m/s | Mann | VMG/fart kn | Mot sertifikatet | Vinkel | Halvveis ute | Midt i båten | Slik sitter de |', '|---|---|---|---|---|---|---|---|');
  for (const w of WINDS) for (const n of CREWS) {
    const kn = w / KN, cfg = cfgOf(n, 1), max = crewMoment(cfg);
    const speed = polar => {
      const p = polarAt(polar, kn);
      return twa < 70 ? { v: p.beatSpeed * Math.cos(p.beat * RAD), a: p.beat } : twa > 135 ? { v: p.runSpeed * -Math.cos(p.gybe * RAD), a: p.gybe } : { v: p.target(twa), a: twa };
    };
    const at = k => speed(crewPolar('orc', { ...cfg, moment: max * k })).v;
    const [best, half, mid] = [speed(crewPolar('orc', cfg)), at(0.5), at(0)];
    const rel = v => (v >= best.v * 0.999 ? 'likt' : `−${num((1 - v / best.v) * 100)} %`);
    const { people } = autoLayout(n, 1, twa, kn, powerOf(kn, twa));
    const deck = people.slice(2), where = twa >= 120 ? (kn < 8 ? 'frem og litt i le' : kn < 15 ? 'midtskips, fordelt' : 'akterover')
      : deck[0].s >= 0.95 ? 'på kanten i lo, største bredde' : deck[0].s >= 0.7 ? 'i lo, midtskips' : deck[0].s > 0 ? 'fordelt, midtskips' : 'foran, i le';
    const change = (best.v / speed('orc').v - 1) * 100;
    say(`| ${w} | ${n} | ${num(best.v, 2)} | ${change > 0.05 ? '+' : ''}${num(change)} % | ${num(best.a)}° | ${rel(half)} | ${rel(mid)} | ${deck.length} ${where} |`);
  }
  say('');
}

say('## Roller (forslag, vanlig praksis)', '',
  '| Mann | Cockpit | Ved runding og manøver | Mellom manøvrene |', '|---|---|---|---|',
  '| 4 | Rormann + storseil/fokk | 1 baug, 1 pit | begge på kanten |',
  '| 5 | Rormann + storseil/fokk | baug, pit, 1 mast | tre på kanten |',
  '| 6 | Rormann + storseil + fokk | baug, mast, pit | tre på kanten |',
  '| 7 | Rormann + storseil + fokk | baug, mast, pit, 1 ekstra | fire på kanten |', '',
  '- Rormann sitter akterst, i lo når det blåser og i le i lite vind så seilfronten synes.',
  '- Rormann + 2 gir bedre trim, men koster noen sekunder i rettende moment (se banetid over). Modellen regner ikke gevinsten av bedre trim.', '');

say('## Forbehold', '',
  '- Tallene mellom 170 og 415 kg er forankret i ORCs beregninger. 6 og 7 mann ligger utenfor og er mer usikre.',
  '- Forskjeller under ca. 0,3 % bør regnes som like.',
  '- Manøvrer er regnet like raske uansett antall. I praksis går slag og spinnakerskift ofte raskere med flere.',
  '- Sertifikatene har maks mannskapsvekt 415 kg. 5 × 85 = 425 kg, 6 × 85 = 510 kg og 7 × 85 = 595 kg ligger over.',
  '- Sjekk tallene mot loggen på vannet før dere stoler på dem.');
console.log(out.join('\n'));
