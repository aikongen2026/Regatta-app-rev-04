// Plassering av mannskap (auto og manuell). Fartsvirkningen regnes i crewpolar.js.
import { BOAT } from './crewpolar.js';

/** Sertifikatenes maks- og minstevekt for mannskap (kg). Minst gjelder bare når regattaen krever det. */
export const LIMITS = { orc: [285, 415], nonspin: [285, 415], doublehanded: [120, 170] };

/** Halve bredden (m) i posisjon y: 0 = baug, 1 = hekk. Samme form som skissen. */
export const beamAt = y => BOAT.halfBeam * Math.sin(Math.PI * Math.min(0.62, Math.max(0.02, y) * 0.95)) ** 0.7;

/**
 * Anbefalt plassering. s: +1 = så langt ut i lo man kommer fra sin plass, -1 = tilsvarende i le.
 * De første er rormann + cockpit, som aldri når lenger ut enn 70 % av halve bredden.
 * power (0-1) kommer fra ORC-sertifikatene: hvor mye rettende moment betyr i gjeldende forhold.
 */
export function autoLayout(n, cockpit, twa, tws, power = 0) {
  const down = Math.abs(twa) >= 120, aft = Math.min(n, 1 + cockpit);
  const hard = !down && power >= 0.35, medium = !down && !hard && tws >= 8;
  const side = down ? 0.3 : hard ? 1 : medium ? 0.75 : tws < 6 ? -0.4 : 0.3;
  const railY = down ? (tws < 8 ? 0.34 : tws < 15 ? 0.52 : 0.68) : tws < 7 ? 0.4 : tws < 11 ? 0.5 : 0.54;
  const aftSide = hard ? 1 : medium ? 0.85 : -0.6;
  const people = [{ y: 0.87, s: down ? 0.5 : aftSide, role: 'Rormann' }];
  const roles = [down ? 'Storseil og spinnaker' : 'Storseil og fokk', down ? 'Spinnakerskjøt' : 'Fokk'];
  if (aft === 3) roles[0] = 'Storseil';
  for (let i = 1; i < aft; i++) people.push({ y: 0.76 - (i - 1) * 0.08, s: i === 1 || hard ? aftSide : -aftSide, role: roles[i - 1] });
  for (let i = 0; i < n - aft; i++) {
    const s = down ? (i % 2 ? -side : side) : side;
    people.push({ y: railY + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.065, s, role: down ? 'Flytende vekt' : hard ? 'Kant' : 'Midtskips' });
  }
  const text = down
    ? tws < 8 ? 'Lite vind på lens: vekt frem og litt i le, så akterspeilet løftes. Sitt stille og samlet.'
      : tws < 15 ? 'Middels vind på lens: hold båten flat med vekten fordelt, omtrent midtskips.'
        : 'Frisk vind på lens: vekten akterover så baugen ikke graver.'
    : hard ? 'Båten har kraft nok til overs: alle på kanten i lo ved største bredde, cockpit sitter i lo.'
      : medium ? 'Middels vind: flytt folk opp i lo til krengningen er jevn og liten. Sitt tett og midtskips.'
        : 'Lite vind: samle vekten frem mot masten og la båten krenge litt i le. Sitt stille.';
  return { people, text };
}

/** Rettende moment (kg·m) for en gitt plassering. Cockpit når aldri lenger ut enn 70 % av halve bredden. */
export function momentOf(people, kg, cockpit) {
  const aft = Math.min(people.length, 1 + cockpit);
  return people.reduce((sum, p, i) => sum + kg * p.s * (i < aft ? 0.7 * BOAT.halfBeam : Math.min(BOAT.railArm, beamAt(p.y))), 0);
}

/** Ekstra motstand når vekten ligger for langt frem eller akter. Tommelfingerregel. */
export function trimPenalty(people, auto, kg) {
  const mean = list => list.reduce((s, p) => s + p.y, 0) / list.length;
  const off = (mean(people) - mean(auto)) * BOAT.L;
  return Math.min(0.05, 0.015 * off * off * (people.length * kg / 425));
}
