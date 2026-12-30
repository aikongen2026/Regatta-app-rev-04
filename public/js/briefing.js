// Banebriefing før start, «trygg side»-sjekk og sammenligning av to værmodeller.
import { route } from './router.js';
import { makeField } from './wind.js';
import { polarAt } from './polar.js';
import { roundingPoints, appendRounding } from './rounding.js';
import { angDiff, norm, bearing, distance, destination, frame, KN } from './geo.js';

export const SCENARIOS = [
  { id: 'base', name: 'Varselet' },
  { id: 'left', name: 'Vinden 10° mot venstre', twd: -10 },
  { id: 'right', name: 'Vinden 10° mot høyre', twd: 10 },
  { id: 'less', name: '20 % mindre vind', factor: 0.8 },
  { id: 'more', name: '20 % mer vind', factor: 1.2 },
];

export const shifted = (field, { twd = 0, factor = 1 } = {}) => ({
  sample(lat, lon, t) {
    const s = field.sample(lat, lon, t);
    s.twd = norm(s.twd + twd);
    s.tws *= factor;
    return s;
  },
});

// Vindfeltet fra den andre værmodellen (punktenes `alt`-serier), null hvis den mangler
export const altField = points => makeField((points || []).filter(p => p.alt?.length).map(p => ({ ...p, series: p.alt })));

// Forskjellen mellom modellene på ett sted og tidspunkt. null utenfor dataene til den andre.
export function modelGap(points, lat, lon, t) {
  const a = makeField(points), b = altField(points);
  const covered = (points || []).some(p => p.alt?.length && t >= p.alt[0].t - 3600000 && t <= p.alt[p.alt.length - 1].t + 3600000);
  if (!a || !b || !covered) return null;
  const main = a.sample(lat, lon, t), other = b.sample(lat, lon, t);
  const twd = angDiff(other.twd, main.twd), tws = other.tws - main.tws;
  return { main, other, twd, tws, disagree: Math.abs(twd) > 20 || Math.abs(tws) > 5 };
}

// Landdata som i tillegg stenger den ene siden av rettlinja mot merket (side: 1 = hold til høyre)
function halfPlane(land, from, to, side) {
  const F = frame(from[0], from[1]), b = F.toXY(to[0], to[1]), length = Math.hypot(b[0], b[1]) || 1;
  const slack = Math.max(60, length * 0.05);
  const inside = ([lat, lon]) => {
    const p = F.toXY(lat, lon);
    return side * (b[1] * p[0] - b[0] * p[1]) / length >= -slack; // positivt = høyre for linja
  };
  return { clear: (a, c, ...rest) => inside(a) && inside(c) && (!land || land.clear(a, c, ...rest)) };
}

export function sailAdvice(type, twa, tws, polar) {
  if (type !== 'kryss' && Math.abs(twa) >= 105 && polar !== 'nonspin') return tws > 18 ? 'Spinnaker (vurder forholdene)' : 'Spinnaker';
  if (tws <= 10) return 'Genoa 23,81 (IRC: 20,92)';
  if (tws <= 14) return '23,81, bytt ned ved mye krengning';
  return 'Genoa 20,92';
}

// Leggen etter neste merke: hva slags legg, hvilke halser, tilsynelatende vind og seil.
// wind: vinden mot vannet ved merket (tws i knop).
export function nextLeg({ mark, next, wind, polar = 'orc', performance = 1, sails = polar }) {
  const course = bearing(mark, next), twa = angDiff(wind.twd, course); // > 0: vinden inn fra styrbord
  const p = polarAt(polar, wind.tws), a = Math.abs(twa);
  const type = a < p.beat + 5 ? 'kryss' : a > p.gybe - 8 ? 'lens' : 'slør';
  const side = twa >= 0 ? 'styrbord' : 'babord';
  const rad = a * Math.PI / 180, speed = p.target(a) * performance;
  const awa = type === 'kryss' ? null : Math.round(Math.abs(Math.atan2(wind.tws * Math.sin(rad), wind.tws * Math.cos(rad) + speed)) * 180 / Math.PI / 5) * 5;
  const sail = sailAdvice(type, a, wind.tws, sails);
  const board = type === 'kryss'
    ? (a > 8 && a < p.beat - 3 ? `lengst på ${side} halser` : 'like langt på begge halser')
    : `${side} halser`;
  const parts = [type, board, awa == null ? null : `tilsynelatende vind ${awa}°`, sail].filter(Boolean);
  return { type, side, course, twa, awa, sail, text: parts.join(', ') };
}

// Seil hele banen etter hverandre. legs: [{name, mark, round}], der round = {prev, next, side} eller null.
export function courseRun({ start, legs, field, land, opts, t0, sides = true }) {
  let at = start, t = t0, tack = 0;
  const out = [];
  for (const leg of legs) {
    const arc = leg.round ? roundingPoints(leg.round.prev, leg.mark, leg.round.next, leg.round.side) : [];
    const target = arc[0] || leg.mark;
    const base = { ...opts, field, land, t0: t, tack };
    const r = route(at, target, base);
    if (!r.ok) { out.push({ name: leg.name, ok: false, reason: r.reason }); break; }
    const meters = distance(at, leg.mark), course = bearing(at, leg.mark);
    const middle = destination(at, course, meters / 2);
    const wind = field.sample(middle[0], middle[1], t + r.seconds * 500);
    const polar = polarAt(opts.polar || 'orc', wind.tws);
    const twa = angDiff(course, wind.twd); // negativ = vinden fra høyre for kursen
    const type = Math.abs(twa) < polar.beat + 5 ? 'kryss' : Math.abs(twa) > polar.gybe - 8 ? 'lens' : 'slør';

    // Hva koster det å holde seg til venstre eller høyre for rettlinja?
    let side = null, gain = 0, noRoute = null;
    if (sides && type !== 'slør') {
      const time = s => {
        const x = route(at, target, { ...base, land: halfPlane(land, at, target, s), quick: true });
        return x.ok ? x.seconds : null;
      };
      const right = time(1), left = time(-1);
      // Et søk uten svar er ukjent, ikke et tegn på at den andre siden er raskest
      if (right == null || left == null) noRoute = right != null ? 'venstre' : left != null ? 'høyre' : 'begge';
      else {
        gain = left - right; // positivt = høyre raskest
        const limit = Math.max(15, r.seconds * 0.01);
        side = Math.abs(gain) < limit ? 'likt' : gain > 0 ? 'høyre' : 'venstre';
      }
    }
    const first = r.points[1];
    if (arc.length) appendRounding(r, arc);
    const end = r.points[r.points.length - 1];
    // Lengste bord først: den halsen som peker nærmest merket (vinden til høyre for kursen gir styrbord)
    const off = angDiff(wind.twd, course), lee = type === 'lens' ? angDiff(wind.twd + 180, course) : off;
    const longTack = type === 'slør' || Math.abs(lee) < 5 ? null : (type === 'kryss' ? off > 0 : lee < 0) ? 'styrbord' : 'babord';
    out.push({
      name: leg.name, ok: true, course, meters, seconds: (end.t - t) / 1000, eta: end.t,
      twd: wind.twd, tws: wind.tws, twa: Math.abs(twa), type,
      tacks: r.maneuvers.filter(m => m.type === 'SLÅ').length,
      gybes: r.maneuvers.filter(m => m.type === 'JIBB').length,
      firstTack: first?.twa == null ? null : first.twa >= 0 ? 'babord' : 'styrbord',
      longTack, side, gain, noRoute, sail: sailAdvice(type, twa, wind.tws, opts.sails || opts.polar),
      shallow: !!r.shallow, reducedMargin: !!r.reducedMargin, beyond: opts.until != null && end.t > opts.until,
    });
    at = [end.lat, end.lon]; t = end.t; tack = r.tack;
  }
  return out;
}

// Hvorfor en beregning ikke kan brukes til å anbefale side
const doubt = l => l.shallow ? 'ruten ser bort fra 2,5 m dybde' : l.reducedMargin ? 'ruten går nærmere land enn ønsket klaring'
  : l.beyond ? 'leggen går forbi slutten på værvarselet' : null;

// Samlet vurdering per bein. runs: [{id, name, legs}] der første er varselet.
export function assess(runs) {
  return (runs[0]?.legs || []).map((base, i) => {
    if (!base.ok) return { ...base, verdict: base.reason };
    const all = runs.map(r => r.legs[i]).filter(l => l?.ok);
    const times = all.map(l => l.seconds);
    const sided = all.filter(l => l.side && !doubt(l));
    // Beregninger uten brukbart svar teller med i nevneren, så de svekker rådet
    const unknown = runs.filter(r => { const l = r.legs[i]; return !l?.ok || doubt(l) || l.noRoute; }).length;
    const total = sided.length + unknown;
    const count = side => sided.filter(l => l.side === side).length;
    const n = sided.length;
    let verdict = base.type === 'slør' ? 'Ingen sidevalg' : 'Ikke vurdert';
    let safe = null;
    // Sidevalg vurderes bare for kryss- og lensbein, og når flere enn halvparten av beregningene har et svar
    if (doubt(base)) verdict = `Ikke vurdert: ${doubt(base)}`;
    else if (base.noRoute) verdict = `Ikke vurdert: fant ingen rute på ${base.noRoute === 'begge' ? 'noen av sidene' : `${base.noRoute} side`}`;
    else if (base.type !== 'slør' && n > total / 2 && n >= 2) {
      const [best, other] = count('høyre') >= count('venstre') ? ['høyre', 'venstre'] : ['venstre', 'høyre'];
      if (count(best) >= Math.max(2, total - 1) && !count(other)) { verdict = `Sikker: ${best} side (${count(best)} av ${total})`; safe = best; }
      else if (count(best) >= Math.ceil(total * 0.6) && !count(other)) { verdict = `Trolig ${best} side (${count(best)} av ${total})`; safe = best; }
      else if (count('likt') >= Math.ceil(total * 0.6)) verdict = `Likt (${count('likt')} av ${total}): velg fri vind`;
      else verdict = 'Usikkert: hold dere nær midten';
    }
    const gains = sided.filter(l => l.side === safe && l.gain != null).map(l => Math.abs(l.gain)).sort((a, b) => a - b);
    return {
      ...base, verdict, safe, gain: gains.length ? gains[Math.floor(gains.length / 2)] : null,
      fastest: Math.min(...times), slowest: Math.max(...times),
      flips: new Set(all.map(l => l.longTack).filter(Boolean)).size > 1,
    };
  });
}

// Modell 2 hentet direkte fra Open-Meteo når serveren ikke får den (delte serveradresser blir lett avvist)
export function secondModelUrl(points) {
  const list = key => points.map(p => p[key].toFixed(3)).join(',');
  return `https://api.open-meteo.com/v1/forecast?latitude=${list('lat')}&longitude=${list('lon')}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms&timeformat=unixtime&forecast_days=3&models=icon_seamless`;
}

// Legger svaret på punktene som `alt`, med strøm og bølger fra hovedserien på samme tidspunkt
export function addSecond(points, data) {
  [].concat(data).forEach((d, i) => {
    const series = points[i]?.series, h = d?.hourly;
    if (!series?.length || !h) return;
    const first = series[0].t - 3600000, last = series[series.length - 1].t;
    const alt = h.time.map((s, k) => ({ t: s * 1000, ws: h.wind_speed_10m[k], wd: h.wind_direction_10m[k], gust: h.wind_gusts_10m[k] }))
      .filter(r => r.t >= first && r.t <= last && Number.isFinite(r.ws) && Number.isFinite(r.wd))
      .map(r => {
        const near = series.reduce((a, b) => (Math.abs(b.t - r.t) < Math.abs(a.t - r.t) ? b : a));
        return Math.abs(near.t - r.t) > 2 * 3600000 ? r : { ...r, cs: near.cs, cd: near.cd, wh: near.wh, wfrom: near.wfrom };
      });
    if (alt.length) points[i].alt = alt;
  });
  return points;
}

export const windText = (tws, twd) => `${tws.toFixed(0)} kn (${(tws * KN).toFixed(0)} m/s) fra ${String(Math.round(norm(twd)) % 360).padStart(3, '0')}°`;
