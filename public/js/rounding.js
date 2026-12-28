// Runding av merker på riktig side. side: 'port' = merket skal ligge på babord.
// Båten går alltid rundt bøyen med valgt side inn mot merket, også når banen
// videre går motsatt vei (da blir det en nesten hel sirkel).
import { bearing, destination, distance, angDiff, norm } from './geo.js';

export const ROUND_R = 20; // m klaring til bøyen i ruten

const turnSign = side => (side === 'starboard' ? 1 : -1); // babord runding = mot klokka

/** Buen rundt merket: startvinkel (sett fra merket) og antall grader i rundingsretningen. */
export function arcOf(prev, mark, next, side = 'port') {
  const s = turnSign(side), a = bearing(prev, mark), turn = angDiff(bearing(mark, next), a);
  const sweep = norm(turn * s);
  // Banen går nesten rett fram (eller svinger bare litt motsatt vei): passer på riktig side
  if (sweep < 20 || sweep > 300) return { s, from: norm(a + turn / 2 - s * 90 - s * 35), sweep: 70 };
  return { s, from: norm(a - s * 90), sweep };
}

/** Sant når valgt side går mot banens sving, så båten må ta nesten en hel ekstra runde. */
export function extraTurn(prev, mark, next, side = 'port') {
  const { sweep } = arcOf(prev, mark, next, side);
  return sweep > 210 && sweep <= 300;
}

/** Punktene ruten må innom. `done` = grader av buen som allerede er seilt. */
export function roundingPoints(prev, mark, next, side = 'port', done = -Infinity) {
  const { s, from, sweep } = arcOf(prev, mark, next, side), steps = Math.ceil(sweep / 60);
  const all = Array.from({ length: steps + 1 }, (_, i) => (sweep * i) / steps);
  const left = all.filter(deg => deg > done + 8);
  return (left.length ? left : [sweep]).map(deg => destination(mark, norm(from + s * deg), ROUND_R));
}

/**
 * Følg båten rundt merket. `state.done` teller grader seilt i rundingsretningen
 * (negativt før buen begynner). Gir true når merket er rundet.
 */
export function trackRounding(state, pos, prev, mark, next, side = 'port', reach = 120) {
  if (distance(pos, mark) > reach) { delete state.done; return false; }
  const { s, from, sweep } = arcOf(prev, mark, next, side), here = bearing(mark, pos);
  if (state.done === undefined) state.done = angDiff(here, from) * s;
  else state.done += angDiff(here, state.last) * s;
  state.last = here;
  return state.done >= Math.max(sweep / 2, sweep - 45);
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
