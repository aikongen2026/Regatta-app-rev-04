// Mannskapets virkning på farten, regnet fra Lates egne ORC-sertifikater:
//   Double handed (251263): 170 kg mannskap. Fullt mannskap (251240): 415 kg.
// Forskjellen mellom dem er ORCs egen beregning av vekt og rettende moment, punkt for punkt.
//  - Mellom 170 og 415 kg interpoleres det mellom de to sertifikatene.
//  - Over 415 kg forlenges effekten med 70 % av stigningen (antakelse, ORC har ikke regnet dette).
//  - Vektdelen leses av 4 knops vind, der rettende moment ikke betyr noe.
// Momentet følger ORC VPP-dokumentasjonen §4.4.3: cockpit sitter på 70 % av halve bredden, resten på kanten.
import { POLARS, TWS, TWA, polarAt } from './polar.js';

export const BOAT = { L: 7.35, halfBeam: 1.632, railArm: 1.55 };
export const REF = {
  orc: { n: 415 / 89, kg: 89, cockpit: 1 }, nonspin: { n: 415 / 89, kg: 89, cockpit: 1 },
  doublehanded: { n: 2, kg: 85, cockpit: 1 },
};

/** Rettende moment (kg·m) når alle sitter så langt ute de kan. */
export function crewMoment({ n, kg, cockpit }) {
  const aft = Math.min(n, 1 + cockpit);
  return kg * (Math.max(0, n - aft) * BOAT.railArm + aft * 0.7 * BOAT.halfBeam);
}

const FULL = { w: 415, m: crewMoment(REF.orc) }, DH = { w: 170, m: crewMoment(REF.doublehanded) };
const full = POLARS.orc, dh = POLARS.doublehanded;

/** Faktor mot fullt sertifikatmannskap, gitt DH/fullt-forholdet i punktet (ratio) og i lett vind (light). */
function factor(ratio, light, w, m) {
  const weight = (light - 1) * ((FULL.w - w) / (FULL.w - DH.w));
  const righting = ratio - light; // det DH taper (negativt) på mindre rettende moment
  const s = (FULL.m - m) / (FULL.m - DH.m); // 0 = fullt mannskap, 1 = DH
  const gain = s >= 0 ? righting * s : Math.min(0, righting) * s * 0.7;
  return Math.max(0.7, 1 + weight + gain);
}

const cache = new Map();
/**
 * ORC-polaren justert for mannskapet. cfg = {n, kg, cockpit} og ved manuell plassering
 * {moment, trim} (faktisk moment og ekstra motstand fra vekt frem/akter).
 */
export function crewPolar(mode, cfg) {
  const key = JSON.stringify([mode, cfg]);
  if (cache.has(key)) return cache.get(key);
  const base = POLARS[mode] || full, ref = REF[mode] || REF.orc;
  const w = cfg.n * cfg.kg, m = cfg.moment ?? crewMoment(cfg), trim = 1 - (cfg.trim || 0);
  const refW = ref.n * ref.kg, refM = crewMoment(ref);
  // forholdet ditt mannskap / mannskapet grunnpolaren er regnet med
  const scale = (ratio, light) => (factor(ratio, light, w, m) / factor(ratio, light, refW, refM)) * trim;
  const s = (FULL.m - m) / (FULL.m - DH.m), sRef = (FULL.m - refM) / (FULL.m - DH.m);
  const stretch = x => (x >= 0 ? x : x * 0.7);
  const angle = (list, a, b, i) => Math.min(180, list[i] + Math.max(-4, Math.min(5, (b[i] - a[i]) * (stretch(s) - stretch(sRef)))));
  const out = {
    label: `${base.label} · ${cfg.n} personer`,
    beatAngle: TWS.map((_, i) => angle(base.beatAngle, full.beatAngle, dh.beatAngle, i)),
    gybeAngle: TWS.map((_, i) => angle(base.gybeAngle, full.gybeAngle, dh.gybeAngle, i)),
    beatVMG: base.beatVMG.map((v, i) => v * scale(dh.beatVMG[i] / full.beatVMG[i], dh.beatVMG[0] / full.beatVMG[0])),
    runVMG: base.runVMG.map((v, i) => v * scale(dh.runVMG[i] / full.runVMG[i], dh.runVMG[0] / full.runVMG[0])),
    rows: TWA.map((_, j) => base.rows[j].map((v, i) => v * scale(dh.rows[j][i] / full.rows[j][i], dh.rows[j][0] / full.rows[j][0]))),
  };
  cache.set(key, out);
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  return out;
}

/** 0-1: hvor mye rettende moment betyr her (1 = båten har klart for mye kraft uten mannskap på kanten). */
export function powerOf(kn, twa) {
  const at = mode => polarAt(mode, Math.max(4, kn)).target(twa);
  const light = polarAt('doublehanded', 4).target(twa) / polarAt('orc', 4).target(twa);
  return Math.max(0, Math.min(1, (light - at('doublehanded') / at('orc')) / 0.04));
}
