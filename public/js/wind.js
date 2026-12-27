// Vind, strøm og bølger i tid og rom, pluss kalibrering mot observert vind.
import { angDiff, norm, vec, dirOf, distance, clamp, KN } from './geo.js';

export const OBS_DECAY_MS = 45 * 60 * 1000;

function atTime(series, t) {
  if (t <= series[0].t) return [series[0], series[0], 0];
  for (let i = 1; i < series.length; i++) {
    if (t <= series[i].t) return [series[i - 1], series[i], (t - series[i - 1].t) / (series[i].t - series[i - 1].t)];
  }
  const last = series[series.length - 1];
  return [last, last, 0];
}

const lerp = (a, b, f) => a + (b - a) * f;
const lerpDir = (a, b, f) => norm(a + angDiff(b, a) * f);

function blendPoint(series, t) {
  const [a, b, f] = atTime(series, t);
  return {
    tws: lerp(a.ws, b.ws, f) / KN,
    twd: lerpDir(a.wd, b.wd, f),
    cur: vec(lerpDir(a.cd ?? 0, b.cd ?? 0, f), lerp(a.cs ?? 0, b.cs ?? 0, f)),
    waveH: lerp(a.wh ?? 0, b.wh ?? 0, f),
    waveFrom: lerpDir(a.wfrom ?? a.wd, b.wfrom ?? b.wd, f),
    gust: a.gust != null ? lerp(a.gust, b.gust ?? a.gust, f) / KN : null,
  };
}

/**
 * points: [{lat, lon, series:[{t, ws (m/s), wd (fra), cs (m/s), cd (mot), wh, wfrom}]}]
 * obs: observert vind {t, lat, lon, twd, tws?}
 */
export function makeField(points, obs = null) {
  const pts = (points || []).filter(p => p.series?.length);
  if (!pts.length && !(obs && obs.tws > 0)) return null;

  function raw(lat, lon, t) {
    if (!pts.length) return { tws: obs.tws, twd: obs.twd, cur: [0, 0], waveH: 0, waveFrom: obs.twd, gust: null };
    if (pts.length === 1) return blendPoint(pts[0].series, t);
    // Invers-avstand-vekting av de tre nærmeste punktene
    const near = pts.map(p => ({ p, d: distance([lat, lon], [p.lat, p.lon]) })).sort((a, b) => a.d - b.d).slice(0, 3);
    let W = 0, tws = 0, gust = 0, gustW = 0, wx = 0, wy = 0, cx = 0, cy = 0, wh = 0, vx = 0, vy = 0;
    for (const { p, d } of near) {
      const s = blendPoint(p.series, t);
      const w = 1 / (d + 150) ** 2;
      W += w; tws += s.tws * w; wh += s.waveH * w;
      const u = vec(s.twd, w), v = vec(s.waveFrom, w);
      wx += u[0]; wy += u[1]; vx += v[0]; vy += v[1];
      cx += s.cur[0] * w; cy += s.cur[1] * w;
      if (s.gust != null) { gust += s.gust * w; gustW += w; }
    }
    return { tws: tws / W, twd: dirOf(wx, wy), cur: [cx / W, cy / W], waveH: wh / W, waveFrom: dirOf(vx, vy), gust: gustW ? gust / gustW : null };
  }

  // Korreksjon: avvik mellom observert og varslet vind, avtar med tiden
  let dDir = 0, ratio = 1;
  if (obs && pts.length) {
    const f = raw(obs.lat, obs.lon, obs.t);
    dDir = angDiff(obs.twd, f.twd);
    if (obs.tws > 0 && f.tws > 0.5) ratio = clamp(obs.tws / f.tws, 0.4, 2.5);
  }

  return {
    sample(lat, lon, t) {
      const s = raw(lat, lon, t);
      if (obs && pts.length) {
        const w = Math.exp(-Math.max(0, t - obs.t) / OBS_DECAY_MS);
        s.twd = norm(s.twd + dDir * w);
        s.tws *= 1 + (ratio - 1) * w;
      }
      return s;
    },
  };
}
