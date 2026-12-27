export const rad = d => (d * Math.PI) / 180;
export const deg = r => (r * 180) / Math.PI;
export const norm = d => ((d % 360) + 360) % 360;
/** Minste vinkel fra b til a, -180..180 */
export const angDiff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;
export const KN = 0.514444; // m/s per knop
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const M_PER_DEG = 111195;

/** Flatt lokalt koordinatsystem i meter. Godt nok innenfor en regattabane. */
export function frame(lat0, lon0) {
  const k = Math.cos(rad(lat0));
  return {
    toXY: (lat, lon) => [(lon - lon0) * M_PER_DEG * k, (lat - lat0) * M_PER_DEG],
    toLL: (x, y) => [lat0 + y / M_PER_DEG, lon0 + x / (M_PER_DEG * k)],
  };
}

export function distance(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

export function bearing(a, b) {
  const p1 = rad(a[0]), p2 = rad(b[0]), dl = rad(b[1] - a[1]);
  return norm(deg(Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl))));
}

export function destination(a, brg, meters) {
  const f = frame(a[0], a[1]);
  return f.toLL(Math.sin(rad(brg)) * meters, Math.cos(rad(brg)) * meters);
}

/** Vektor mot en retning (0 = nord), [øst, nord] */
export const vec = (dir, mag) => [Math.sin(rad(dir)) * mag, Math.cos(rad(dir)) * mag];
export const dirOf = (x, y) => norm(deg(Math.atan2(x, y)));
