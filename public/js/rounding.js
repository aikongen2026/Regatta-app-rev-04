// Runding av merker på riktig side. side: 'port' = merket skal ligge på babord.
import { bearing, destination, distance, angDiff, norm } from './geo.js';

export const ROUND_R = 20; // m klaring til bøyen i ruten

const turnSign = side => (side === 'starboard' ? 1 : -1); // babord runding = mot klokka

/** Punktene ruten må innom for å gå rundt merket på riktig side. */
export function roundingPoints(prev, mark, next, side = 'port') {
  const s = turnSign(side), a = bearing(prev, mark), b = bearing(mark, next);
  const turn = angDiff(b, a);
  const at = dir => destination(mark, norm(dir), ROUND_R);
  // Svinger banen motsatt vei (eller nesten ikke), passerer vi bare på riktig side
  if (turn * s < 20) {
    const abeam = a + turn / 2 - s * 90; // to punkter, så båten krysser porten og ikke stopper på den
    return [at(abeam - s * 35), at(abeam + s * 35)];
  }
  const from = a - s * 90, steps = Math.ceil(Math.abs(turn) / 70);
  return Array.from({ length: steps + 1 }, (_, i) => at(from + (s * Math.abs(turn) * i) / steps));
}

/** Punktene som fortsatt ligger foran båten når den er i gang med rundingen. */
export function remainingPoints(points, mark, side, pos) {
  if (distance(pos, mark) > ROUND_R * 2) return points;
  const here = bearing(mark, pos), s = turnSign(side);
  const left = points.filter(p => angDiff(bearing(mark, p), here) * s > 8);
  return left.length ? left : points.slice(-1);
}

/** Retningen ut fra merket som båten må krysse for at det skal være rundet. */
function gate(prev, mark, next, side) {
  const s = turnSign(side), a = bearing(prev, mark), turn = angDiff(bearing(mark, next), a);
  return norm(a + turn / 2 - s * 90);
}

/** Har båten krysset porten på riktig side mellom forrige og nåværende posisjon? */
export function rounded(before, now, prev, mark, next, side = 'port', reach = 120) {
  if (distance(now, mark) > reach) return false;
  const u = gate(prev, mark, next, side), s = turnSign(side);
  const d0 = angDiff(bearing(mark, before), u) * s, d1 = angDiff(bearing(mark, now), u) * s;
  return d0 < 0 && d1 >= 0 && d0 > -120 && d1 < 120;
}

/** Legg rundingen til en ferdig rute (som ender i første rundingspunkt). */
export function appendRounding(route, points) {
  let last = route.points[route.points.length - 1];
  const sog = Math.max(last.sog || 0, 1.5);
  for (const [lat, lon] of points) {
    const d = distance([last.lat, last.lon], [lat, lon]);
    if (d < 3) continue;
    const dir = bearing([last.lat, last.lon], [lat, lon]);
    last = { lat, lon, t: last.t + (d / sog) * 1000, heading: dir, cog: dir, twa: last.twa, sog, arc: true };
    route.points.push(last);
    route.seconds += d / sog;
    route.meters += d;
  }
  return route;
}
