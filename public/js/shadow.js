// Anslag på vindskygge bak land og vindskift observert om bord. Ren tommelfingerregel:
// kystlinjen har ingen høyder, så en lav holme og en skogkledd ås regnes likt.
import { destination, norm } from './geo.js';

const REACH = 500;   // m: så langt i le av land merkes skyggen
const MAX_LOSS = 0.4; // vindtap helt inntil land
const SHIFT_DECAY_MS = 5 * 60000;

/** Andel av vinden (0.6-1) som når punktet p når den kommer fra twd. */
export function makeShadow(land) {
  const cache = new Map();
  // Avstand mot vinden til første kystlinje (Infinity = fritt)
  function toLand(p, dir) {
    // shallowOk=true: bare kystlinje, ikke grunner og skjær
    const free = d => land.clear(p, destination(p, dir, d), 0, [], true);
    if (free(REACH)) return Infinity;
    let lo = 0, hi = REACH;
    while (hi - lo > 30) { const mid = (lo + hi) / 2; if (free(mid)) lo = mid; else hi = mid; }
    return hi;
  }
  return (p, twd) => {
    if (!land.covers(p)) return 1;
    const i = Math.round(p[0] / 0.0005), j = Math.round(p[1] / 0.001), a = Math.round(twd / 10) * 10;
    const key = `${i},${j},${a}`;
    let f = cache.get(key);
    if (f === undefined) {
      const q = [i * 0.0005, j * 0.001];
      // Tre stråler: et smalt skjær skygger mindre enn en bred øy
      const loss = [-12, 0, 12].reduce((s, off) => s + Math.max(0, 1 - toLand(q, a + off) / REACH), 0) / 3;
      f = 1 - MAX_LOSS * loss;
      if (cache.size > 200000) cache.clear();
      cache.set(key, f);
    }
    return f;
  };
}

/** Vindfelt med skygge og observert skift {t, deg} lagt oppå varselet. */
export function adjustField(field, { shadow = null, shift = null } = {}) {
  return {
    sample(lat, lon, t) {
      const s = field.sample(lat, lon, t);
      if (shift) s.twd = norm(s.twd + shift.deg * Math.exp(-Math.max(0, t - shift.t) / SHIFT_DECAY_MS));
      if (shadow) s.tws *= shadow([lat, lon], s.twd);
      return s;
    },
  };
}

/**
 * Skift fra egen kurs: `lift` er grader løft(+)/header(-) mot snittet siste 10 min,
 * tack som i appen. Gir dreiningen i vindretning, eller null hvis den er for liten
 * eller så stor at den heller skyldes at du har falt av.
 */
export function observedShift(t, lift, tack) {
  if (lift == null || !tack || Math.abs(lift) < 5 || Math.abs(lift) > 25) return null;
  return { t, deg: lift * (tack > 0 ? 1 : -1) };
}
