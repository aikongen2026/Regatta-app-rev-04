// Seiltest: sammenligner to seil på kryss ut fra loggede GPS-punkter.
// Et punkt: [t (ms), fart (kn), COG, TWD fra varselet, TWS (kn), hals (-1, 0, 1)]
import { angDiff, norm } from './geo.js';

const SETTLE_RUN = 60000, SETTLE_TACK = 40000, UPWIND = 75;
const mean = v => v.reduce((a, b) => a + b, 0) / v.length;
const meanAngle = v => norm(Math.atan2(mean(v.map(a => Math.sin(a * Math.PI / 180))), mean(v.map(a => Math.cos(a * Math.PI / 180)))) * 180 / Math.PI);
const cos = deg => Math.cos(deg * Math.PI / 180);

// Stabile kryssepunkter: uten innseiling i starten og de første sekundene etter slag
export function steady(samples) {
  const out = [];
  let tack = 0, since = 0;
  for (const s of samples) {
    const [t, sog, cog, twd, , side] = s;
    if (side && side !== tack) { since = tack ? t + SETTLE_TACK : samples[0][0] + SETTLE_RUN; tack = side; }
    if (side && t >= since && sog > 0.5 && Math.abs(angDiff(cog, twd)) < UPWIND) out.push(s);
  }
  return out;
}

// Sekunder etter hvert slag til farten er tilbake på 90 % av farten før slaget
export function tackTimes(samples) {
  const out = [];
  let tack = 0;
  samples.forEach(([t, , , , , side]) => {
    if (!side || side === tack) return;
    if (tack) {
      const before = samples.filter(s => s[0] >= t - 30000 && s[0] < t - 5000).map(s => s[1]);
      const after = samples.filter(s => s[0] >= t && s[0] < t + 90000);
      const low = after.findIndex(s => before.length && s[1] < 0.9 * mean(before));
      const back = low < 0 ? null : after.slice(low).find(s => s[1] >= 0.9 * mean(before));
      if (before.length >= 5 && low >= 0 && back) out.push((back[0] - t) / 1000);
    }
    tack = side;
  });
  return out;
}

// Ett løp. Har løpet begge halser, regnes vindretningen ut fra egne kurser
// (midt mellom dem), slik at unøyaktig varselvind ikke slår inn i VMG.
export function runStats(samples) {
  const good = steady(samples), sides = {};
  for (const side of [1, -1]) {
    const v = good.filter(s => s[5] === side);
    if (v.length >= 30) sides[side] = v;
  }
  const own = sides[1] && sides[-1];
  const half = own ? Math.abs(angDiff(meanAngle(sides[1].map(s => s[2])), meanAngle(sides[-1].map(s => s[2])))) / 2 : null;
  const tacks = {};
  for (const [side, v] of Object.entries(sides)) {
    const sog = mean(v.map(s => s[1]));
    const twa = half ?? mean(v.map(s => Math.abs(angDiff(s[2], s[3]))));
    tacks[side] = { n: v.length, sog, twa, vmg: sog * cos(twa), tws: mean(v.map(s => s[4])) };
  }
  return { tacks, own: !!own, tackTimes: tackTimes(samples) };
}

// Samlet for seil A (0) og B (1). Halsene veier likt, så strøm og bølger slår mindre inn.
export function compare(runs) {
  const sails = [0, 1].map(sail => {
    const stats = runs.filter(r => r.sail === sail).map(r => runStats(r.samples));
    const tacks = {};
    for (const side of [1, -1]) {
      const v = stats.map(s => s.tacks[side]).filter(Boolean);
      const n = v.reduce((a, b) => a + b.n, 0);
      if (n) tacks[side] = Object.fromEntries(['sog', 'twa', 'vmg', 'tws'].map(k => [k, v.reduce((a, b) => a + b[k] * b.n, 0) / n]).concat([['n', n]]));
    }
    const both = tacks[1] && tacks[-1];
    const avg = k => both ? (tacks[1][k] + tacks[-1][k]) / 2 : null;
    const times = stats.flatMap(s => s.tackTimes);
    return { tacks, stats, runs: stats.filter(s => Object.keys(s.tacks).length).length, sog: avg('sog'), vmg: avg('vmg'), tws: avg('tws'), tackTime: times.length ? mean(times) : null };
  });
  const [a, b] = sails;
  if (a.vmg == null || b.vmg == null) return { sails, diff: null, verdict: 'Logg begge halser med begge seil.' };
  const diff = (a.vmg / b.vmg - 1) * 100;
  const perTack = [1, -1].map(side => (a.tacks[side].vmg / b.tacks[side].vmg - 1) * 100);
  const windy = Math.abs(a.tws - b.tws) > 1.5;
  // Forskjellen må være klart større enn spriket mellom løpene (samlet for seil og hals)
  let squares = 0, free = 0, inverse = 0;
  for (const sail of sails) for (const side of [1, -1]) {
    const v = sail.stats.map(s => s.tacks[side]?.vmg).filter(x => x != null);
    const m = mean(v);
    squares += v.reduce((s, x) => s + (x - m) ** 2, 0); free += v.length - 1; inverse += 1 / v.length;
  }
  const error = free ? Math.sqrt(squares / free * inverse) / 2 / b.vmg * 100 : Infinity;
  const count = Math.min(a.runs, b.runs), factor = count >= 4 ? 2.2 : count === 3 ? 2.5 : 3;
  const clear = count >= 2 && Math.abs(diff) >= Math.max(1, factor * error) && perTack.every(d => Math.sign(d) === Math.sign(diff));
  const verdict = windy ? 'Vinden var for ulik mellom seilene. Ta flere løp.'
    : clear ? 'Tydelig forskjell: samme vinner på begge halser, og større enn spriket mellom løpene.'
    : Math.min(a.runs, b.runs) < 2 ? 'Foreløpig: ta minst to løp med hvert seil.'
    : 'Ikke sikker forskjell. Ta flere løp.';
  return { sails, diff, verdict };
}

// Simulatorløp merkes ved logging. Eldre løp uten merke kjennes på at det går flere sekunder mellom punktene.
export function simulated(run) {
  if (run.demo != null) return run.demo;
  const gaps = run.samples.slice(1).map((s, i) => s[0] - run.samples[i][0]).sort((a, b) => a - b);
  return gaps.length > 0 && gaps[Math.floor(gaps.length / 2)] >= 2500;
}

// Det som vises: bare ekte løp sammenlignes. Finnes bare simulatorløp, vises tallene uten konklusjon.
export function evaluate(runs) {
  const real = runs.filter(r => !simulated(r)), excluded = runs.length - real.length;
  if (real.length || !excluded) return { ...compare(real), simulator: false, excluded };
  return { ...compare(runs), diff: null, verdict: 'Simulatoren bruker samme polar for begge seil, så tallene sier ingenting om seilene.', simulator: true, excluded: 0 };
}

export function toCsv(test) {
  const rows = [['seil', 'løp', 'tid', 'fart_kn', 'cog', 'twd_varsel', 'tws_kn', 'hals', 'merknad', 'kilde']];
  test.runs.forEach((r, i) => r.samples.forEach(([t, sog, cog, twd, tws, side]) => rows.push([
    test.names[r.sail], i + 1, new Date(t).toISOString(), sog, cog, twd, tws, side === 1 ? 'styrbord' : side === -1 ? 'babord' : '', r.note || '', simulated(r) ? 'simulator' : 'gps',
  ])));
  return rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
}
