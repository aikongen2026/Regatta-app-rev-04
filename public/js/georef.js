// Legger et bilde (piksler) på kartet ut fra to eller flere kjente punkter: flytting, skalering og rotasjon.
const R = 6378137, RAD = Math.PI / 180;
const toWorld = (lat, lon) => [R * lon * RAD, R * Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2))];
const toLatLon = (x, y) => [(2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / RAD, x / R / RAD];

/**
 * pairs = [{x, y, lat, lon}]. Returnerer (x, y) => [lat, lon], eller null når punktene ligger for tett.
 * Minste kvadraters tilpasning, regnet som komplekse tall (bildets y går nedover, derfor -y).
 */
export function fitImage(pairs) {
  if (pairs.length < 2) return null;
  const list = pairs.map(p => ({ p: [p.x, -p.y], w: toWorld(p.lat, p.lon) }));
  const mean = key => [0, 1].map(i => list.reduce((s, e) => s + e[key][i], 0) / list.length);
  const pm = mean('p'), wm = mean('w');
  let re = 0, im = 0, size = 0;
  for (const { p, w } of list) {
    const px = p[0] - pm[0], py = p[1] - pm[1], wx = w[0] - wm[0], wy = w[1] - wm[1];
    re += px * wx + py * wy;
    im += px * wy - py * wx;
    size += px * px + py * py;
  }
  if (size < 400) return null; // under ca. 30 piksler mellom punktene blir det for unøyaktig
  re /= size; im /= size;
  return (x, y) => {
    const px = x - pm[0], py = -y - pm[1];
    return toLatLon(wm[0] + re * px - im * py, wm[1] + im * px + re * py);
  };
}
