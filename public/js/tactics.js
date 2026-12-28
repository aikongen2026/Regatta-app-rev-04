// Små, raske beregninger som kjører på hver GPS-oppdatering.
import { angDiff, norm, vec, dirOf, bearing, distance, frame, rad, KN } from './geo.js';
import { polarAt, waveFactor } from './polar.js';
import { overWater } from './wind.js';

/** Kurs og fart over grunn på kryss/lens-bordene, inkludert strøm. */
export function boards(sample, polar = 'orc', upwind = true, performance = 1) {
  const wind = overWater(sample), p = polarAt(polar, wind.tws);
  const angle = upwind ? p.beat : p.gybe;
  const speed = (upwind ? p.beatSpeed : p.runSpeed) * KN;
  const make = tack => {
    const heading = norm(wind.twd - tack * angle);
    const u = vec(heading, speed * performance * waveFactor(heading, sample)); // samme fart som ruten
    const x = u[0] + sample.cur[0], y = u[1] + sample.cur[1];
    return { tack, heading, cog: dirOf(x, y), sog: Math.hypot(x, y) };
  };
  return { angle, starboard: make(1), port: make(-1) };
}

/**
 * Laylines: linjene inn mot merket på hvert bord, og om vi er forbi.
 * Returnerer null når merket kan seiles direkte.
 */
export function laylines(boat, mark, sample, polar, performance, length) {
  const brg = bearing(boat, mark);
  const wind = overWater(sample), twa = Math.abs(angDiff(brg, wind.twd));
  const p = polarAt(polar, wind.tws);
  const upwind = twa < 90;
  if (upwind ? twa > p.beat + 25 : twa < p.gybe - 25) return null;
  const b = boards(sample, polar, upwind, performance);
  const len = length || Math.max(300, distance(boat, mark) * 1.1);
  const F = frame(mark[0], mark[1]);
  const line = board => F.toLL(...vec(norm(board.cog + 180), len));
  return { upwind, port: line(b.port), starboard: line(b.starboard), boards: b };
}

/**
 * Står vi på layline? Slå/jibb nå når det andre bordet når merket.
 * margin = grader ekstra for sikkerhet (overseiling).
 */
export function onLayline(boat, mark, sample, polar, currentTack, margin = 1, performance = 1) {
  const brg = bearing(boat, mark);
  const upwind = Math.abs(angDiff(brg, overWater(sample).twd)) < 90;
  const b = boards(sample, polar, upwind, performance);
  const mine = currentTack > 0 ? b.starboard : b.port;
  const other = currentTack > 0 ? b.port : b.starboard;
  const span = angDiff(other.cog, mine.cog);
  const toMark = angDiff(brg, mine.cog);
  // Merket ligger mellom bordene: vi må fortsatt to bord. På/forbi det andre: slå.
  const passed = Math.sign(span) === Math.sign(toMark) && Math.abs(toMark) >= Math.abs(span) - margin;
  return passed && Math.abs(span) > 20;
}

/** Løpende vurdering av halser, løft og header fra GPS-kurs. */
export function makeShiftTracker() {
  let history = { 1: [], '-1': [] };
  return {
    reset() { history = { 1: [], '-1': [] }; },
    add(t, cog, tack) {
      const h = history[tack];
      if (!h) return null;
      h.push({ t, cog });
      while (h.length && t - h[0].t > 10 * 60000) h.shift();
      const mean = list => dirOf(list.reduce((s, r) => s + Math.sin(rad(r.cog)), 0), list.reduce((s, r) => s + Math.cos(rad(r.cog)), 0));
      const recent = h.filter(r => t - r.t <= 20000);
      if (h.length < 30 || t - h[0].t < 90000 || !recent.length) return null;
      // Positiv = løft (kursen har dreid mot vinden)
      return Math.round(angDiff(mean(recent), mean(h)) * (tack > 0 ? 1 : -1));
    },
  };
}

/** Trend i vindloggen [{t, twd}]: snitt, dreining i grader per 10 min og pendling. */
export function windTrend(log) {
  if (log.length < 20 || log[log.length - 1].t - log[0].t < 3 * 60000) return null;
  const mean = dirOf(log.reduce((s, r) => s + Math.sin(rad(r.twd)), 0), log.reduce((s, r) => s + Math.cos(rad(r.twd)), 0));
  const x = log.map(r => (r.t - log[0].t) / 600000), y = log.map(r => angDiff(r.twd, mean));
  const mx = x.reduce((a, b) => a + b) / x.length, my = y.reduce((a, b) => a + b) / y.length;
  const slope = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / x.reduce((s, v) => s + (v - mx) ** 2, 0);
  const swing = Math.sqrt(y.reduce((s, v, i) => s + (v - my - slope * (x[i] - mx)) ** 2, 0) / y.length) * Math.SQRT2;
  return { mean, slope, swing };
}

/** Sann vindretning fra styrt kurs på bidevind. */
export function windFromCloseHauled(cog, tack, tws, polar, current = [0, 0], sog = 0) {
  let heading = cog;
  if (sog > 0.5) {
    const v = vec(cog, sog);
    heading = dirOf(v[0] - current[0], v[1] - current[1]);
  }
  // Kursen gir vinden mot vannet; strømmen legges til igjen så svaret er vinden over grunn
  const air = vec(heading + tack * polarAt(polar, tws).beat + 180, tws * KN);
  return norm(dirOf(air[0] + current[0], air[1] + current[1]) + 180);
}

/**
 * Startlinje: avstand, tid til linjen og favorisert ende.
 * pin = venstre ende, boat = startbåt. course = retning til første merke.
 */
export function startInfo({ pos, pin, boat, twd, sog, cog, course }) {
  if (!pin || !boat) return null;
  const F = frame(pin[0], pin[1]);
  const b = F.toXY(boat[0], boat[1]);
  const len = Math.hypot(b[0], b[1]);
  if (len < 5) return null;
  const u = [b[0] / len, b[1] / len];
  let n = [-u[1], u[0]]; // normal til linjen
  const ref = vec(course ?? twd ?? dirOf(n[0], n[1]), 1);
  if (n[0] * ref[0] + n[1] * ref[1] < 0) n = [-n[0], -n[1]]; // peker mot banesiden
  const out = { length: len };
  if (twd != null) {
    const w = vec(twd, 1);
    const along = u[0] * w[0] + u[1] * w[1]; // + = båtenden ligger lengst mot vinden
    out.biasMeters = Math.abs(along) * len;
    out.biasDeg = (Math.asin(Math.min(1, Math.abs(along))) * 180) / Math.PI;
    out.favoured = out.biasDeg < 3 ? 'jevn' : along > 0 ? 'båt' : 'pinne';
  }
  if (pos) {
    const p = F.toXY(pos[0], pos[1]);
    out.side = p[0] * n[0] + p[1] * n[1]; // + = over linjen
    const a = p[0] * u[0] + p[1] * u[1];
    const off = a < 0 ? -a : a > len ? a - len : 0;
    out.distance = Math.hypot(out.side, off);
    if (sog > 0.3 && cog != null) {
      const v = vec(cog, sog);
      const closing = (v[0] * n[0] + v[1] * n[1]) * -Math.sign(out.side || -1);
      out.timeToLine = closing > 0.2 ? Math.abs(out.side) / closing : null;
    }
  }
  return out;
}

/** Sekunder vi må være foran en konkurrent i mål for å slå dem på korrigert tid (tid × tall).
 *  Negativt tall: så mye kan vi være bak. seconds = vår egen seiltid. */
export const mustBeat = (own, rival, seconds) => seconds * (own / rival - 1);

/** Én båt per linje: «Navn 0,985». */
export const parseRivals = text => String(text || '').split('\n').map(line => {
  const m = line.trim().match(/^(.+?)[\s;:]+(\d+(?:[.,]\d+)?)$/);
  const factor = m ? Number(m[2].replace(',', '.')) : 0;
  return factor > 0.5 && factor < 2 ? { name: m[1].trim(), factor } : null;
}).filter(Boolean);

/** Har vi rundet/passert merket? state huskes mellom kall. */
export function passedMark(pos, mark, radius, state) {
  const d = distance(pos, mark);
  state.min = Math.min(state.min ?? Infinity, d);
  return d <= radius || (state.min <= radius * 2 && d > state.min + radius * 0.6);
}
