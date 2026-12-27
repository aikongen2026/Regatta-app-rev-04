// ORC-sertifikat 2026 for Late NOR 6263 (Nessy 94).
// Standardtabellen er kontrollert mot sertifikat 251240 den 27.12.2026.
// Double handed er kontrollert mot sertifikat 251263, Non-spin mot sertifikat-PDF-en (NonSpin/HSF).
import { clamp } from './geo.js';

export const TWS = [4, 6, 8, 10, 12, 14, 16, 20, 24];
export const TWA = [52, 60, 75, 90, 110, 120, 135, 150];

export const POLARS = {
  orc: {
    label: 'ORC 2026',
    beatAngle: [45.7, 42.6, 40.7, 38.8, 37.9, 37.7, 37.7, 38.4, 39.9],
    beatVMG: [2.38, 3.31, 3.98, 4.41, 4.62, 4.70, 4.74, 4.74, 4.63],
    rows: [
      [3.71, 5.00, 5.81, 6.24, 6.46, 6.56, 6.61, 6.67, 6.65],
      [3.96, 5.24, 6.00, 6.39, 6.60, 6.73, 6.80, 6.89, 6.91],
      [4.13, 5.38, 6.12, 6.51, 6.76, 6.95, 7.10, 7.29, 7.40],
      [4.01, 5.27, 6.08, 6.57, 6.87, 7.08, 7.30, 7.67, 7.88],
      [3.73, 5.14, 6.10, 6.63, 7.00, 7.36, 7.70, 8.15, 8.44],
      [3.56, 4.94, 5.93, 6.53, 6.92, 7.31, 7.69, 8.36, 8.96],
      [3.09, 4.42, 5.43, 6.18, 6.65, 7.04, 7.45, 8.22, 9.17],
      [2.54, 3.75, 4.79, 5.66, 6.28, 6.70, 7.07, 7.82, 8.61],
    ],
    runVMG: [2.20, 3.25, 4.15, 4.94, 5.62, 6.16, 6.57, 7.26, 7.95],
    gybeAngle: [142.0, 147.1, 151.9, 155.6, 163.3, 170.0, 178.1, 178.1, 178.1],
  },
  doublehanded: {
    label: 'ORC Double handed 2026',
    beatAngle: [45.4, 42.0, 40.4, 39.3, 39.3, 39.4, 39.7, 40.8, 43.2],
    beatVMG: [2.41, 3.32, 3.94, 4.29, 4.42, 4.47, 4.49, 4.44, 4.26],
    rows: [
      [3.74, 4.97, 5.76, 6.14, 6.32, 6.39, 6.43, 6.45, 6.38],
      [3.99, 5.20, 5.94, 6.31, 6.50, 6.59, 6.65, 6.70, 6.68],
      [4.15, 5.35, 6.07, 6.46, 6.69, 6.85, 6.97, 7.12, 7.19],
      [4.05, 5.27, 6.04, 6.49, 6.77, 7.01, 7.22, 7.54, 7.72],
      [3.76, 5.15, 6.08, 6.60, 6.96, 7.31, 7.61, 7.92, 8.08],
      [3.59, 4.96, 5.93, 6.52, 6.92, 7.30, 7.67, 8.29, 8.66],
      [3.12, 4.44, 5.45, 6.19, 6.67, 7.08, 7.50, 8.28, 9.33],
      [2.57, 3.78, 4.81, 5.67, 6.29, 6.72, 7.12, 7.90, 8.80],
    ],
    runVMG: [2.22, 3.27, 4.17, 4.95, 5.63, 6.16, 6.59, 7.33, 8.04],
    gybeAngle: [141.5, 147.1, 151.9, 155.7, 163.6, 169.6, 177.2, 177.2, 177.2],
  },
  nonspin: {
    label: 'Non-spin/HSF 2026',
    beatAngle: [45.7, 42.6, 40.7, 38.8, 37.9, 37.7, 37.8, 38.3, 40.0],
    beatVMG: [2.38, 3.31, 3.98, 4.41, 4.62, 4.70, 4.74, 4.74, 4.63],
    rows: [
      [3.71, 5.00, 5.82, 6.24, 6.46, 6.56, 6.61, 6.67, 6.65],
      [3.96, 5.24, 6.00, 6.39, 6.60, 6.73, 6.80, 6.89, 6.91],
      [4.13, 5.38, 6.12, 6.51, 6.76, 6.95, 7.10, 7.29, 7.40],
      [4.01, 5.27, 6.08, 6.52, 6.81, 7.06, 7.30, 7.68, 7.88],
      [3.43, 4.72, 5.70, 6.33, 6.72, 7.06, 7.40, 8.00, 8.51],
      [3.14, 4.46, 5.46, 6.16, 6.60, 6.94, 7.29, 7.95, 8.61],
      [2.67, 3.93, 4.93, 5.74, 6.30, 6.67, 7.00, 7.68, 8.35],
      [2.23, 3.34, 4.33, 5.17, 5.86, 6.35, 6.70, 7.34, 7.98],
    ],
    runVMG: [1.93, 2.90, 3.76, 4.54, 5.25, 5.87, 6.33, 6.97, 7.60],
    gybeAngle: [142.4, 147.8, 153.7, 162.2, 170.5, 177.7, 179.5, 179.7, 179.7],
  },
};

function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
  }
  return ys[ys.length - 1];
}

/**
 * Polar ved gitt sann vindstyrke (knop).
 * speed(twa) gir 0 innenfor kryssvinkelen og dypere enn jibbevinkelen.
 */
export function polarAt(mode, tws) {
  const p = typeof mode === 'object' ? mode : POLARS[mode] || POLARS.orc; // objekt = justert polar
  const w = clamp(tws, 0, 24);
  const light = w < 4 ? w / 4 : 1; // under 4 kn: skaler ned lineært
  const beat = interp(TWS, p.beatAngle, w);
  const gybe = interp(TWS, p.gybeAngle, w);
  const beatSpeed = (interp(TWS, p.beatVMG, w) / Math.cos((beat * Math.PI) / 180)) * light;
  const runSpeed = (interp(TWS, p.runVMG, w) / Math.abs(Math.cos((gybe * Math.PI) / 180))) * light;
  const angles = [beat], speeds = [beatSpeed];
  TWA.forEach((a, i) => {
    if (a > beat && a < gybe) { angles.push(a); speeds.push(interp(TWS, p.rows[i], w) * light); }
  });
  angles.push(gybe); speeds.push(runSpeed);
  return {
    beat, gybe, beatSpeed, runSpeed,
    speed(twa, tolerance = 0) {
      const a = Math.abs(twa);
      if (a < beat - tolerance - 0.05 || a > gybe + tolerance + 0.05) return 0;
      return interp(angles, speeds, a);
    },
    /** Målfart for visning, også utenfor VMG-vinklene */
    target: twa => interp(angles, speeds, clamp(Math.abs(twa), beat, gybe)),
  };
}

/** Fartstap i motsjø. Felles for rute og laylines. */
export function waveFactor(heading, s) {
  if (!s.waveH) return 1;
  const head = Math.max(0, Math.cos(((s.waveFrom - heading) * Math.PI) / 180));
  return 1 - Math.min(0.2, s.waveH * 0.07 * head);
}
