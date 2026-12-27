// Statisk app + værproxy. Ruting skjer i appen, ikke her.
// Vind: MET Norway (locationforecast). Strøm/bølger: MET Norway (oceanforecast).
// Open-Meteo brukes bare hvis MET ikke svarer.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VERSION = '36.4.0';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const UA = process.env.MET_USER_AGENT || `RegattaApp/${VERSION}`;
const HOURS = 30;

const cache = new Map();
async function getJson(url, ttlMs = 10 * 60000) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < ttlMs) return hit.data;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    cache.delete(url);
    cache.set(url, { t: Date.now(), data });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return data;
  } catch (err) {
    if (hit && Date.now() - hit.t < 3 * 3600000) return hit.data; // litt gammelt er bedre enn ingenting
    throw err;
  }
}

const within = series => series.filter(r => r.t > Date.now() - 2 * 3600000 && r.t < Date.now() + HOURS * 3600000);

async function metWind(lat, lon) {
  const d = await getJson(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${lat}&lon=${lon}`);
  return within(d.properties.timeseries.map(r => ({
    t: Date.parse(r.time),
    ws: r.data.instant.details.wind_speed,
    wd: r.data.instant.details.wind_from_direction,
    gust: r.data.instant.details.wind_speed_of_gust ?? null,
  })));
}

async function metSea(lat, lon) {
  const d = await getJson(`https://api.met.no/weatherapi/oceanforecast/2.0/complete?lat=${lat}&lon=${lon}`);
  return within(d.properties.timeseries.map(r => {
    const x = r.data.instant.details;
    return { t: Date.parse(r.time), cs: x.sea_water_speed, cd: x.sea_water_to_direction, wh: x.sea_surface_wave_height, wfrom: x.sea_surface_wave_from_direction };
  }));
}

async function openMeteoWind(lat, lon) {
  const d = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms&timeformat=unixtime&forecast_days=2`);
  const h = d.hourly;
  return within(h.time.map((t, i) => ({ t: t * 1000, ws: h.wind_speed_10m[i], wd: h.wind_direction_10m[i], gust: h.wind_gusts_10m[i] })));
}

function mergeSea(wind, sea) {
  return wind.map(w => {
    let best = null;
    for (const s of sea) if (!best || Math.abs(s.t - w.t) < Math.abs(best.t - w.t)) best = s;
    if (!best || Math.abs(best.t - w.t) > 2 * 3600000) return w;
    const { t, ...rest } = best;
    return { ...w, ...rest };
  });
}

export async function forecastFor(lat, lon) {
  let wind, source = 'MET Norway';
  try {
    wind = await metWind(lat, lon);
    if (!wind.length) throw new Error('tom');
  } catch {
    wind = await openMeteoWind(lat, lon);
    source = 'Open-Meteo (reserve)';
  }
  let sea = [];
  try { sea = await metSea(lat, lon); } catch { /* innaskjærs uten hav-modell */ }
  return { lat: Number(lat), lon: Number(lon), source, sea: sea.length > 0, series: mergeSea(wind, sea) };
}

/** Vinden akkurat nå (MET nowcast, oppdateres ca. hvert 5. minutt). Modell justert med målinger. */
export async function windNow(lat, lon) {
  const d = await getJson(`https://api.met.no/weatherapi/nowcast/2.0/complete?lat=${lat}&lon=${lon}`, 60000);
  const r = d.properties.timeseries[0], x = r.data.instant.details;
  if (!Number.isFinite(x.wind_speed) || !Number.isFinite(x.wind_from_direction)) throw new Error('mangler vind');
  return { t: Date.parse(r.time), lat: Number(lat), lon: Number(lon), tws: x.wind_speed, twd: x.wind_from_direction, gust: x.wind_speed_of_gust ?? null };
}

export function parsePoints(q) {
  const pts = String(q || '').split(';').map(s => s.split(',').map(Number))
    .filter(p => p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
  return pts.slice(0, 12).map(([a, o]) => [a.toFixed(3), o.toFixed(3)]); // MET: maks 4 desimaler
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const zipped = new Map();

export function createApp() {
  return createServer(async (req, res) => {
    const json = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/health') return json(200, { ok: true, version: VERSION });
      if (url.pathname === '/api/wind') {
        const [p] = parsePoints(url.searchParams.get('point'));
        if (!p) return json(400, { ok: false, error: 'point=lat,lon mangler' });
        try { return json(200, { ok: true, ...(await windNow(...p)) }); } catch { return json(502, { ok: false, error: 'Får ikke hentet nå-vind' }); }
      }
      if (url.pathname === '/api/forecast') {
        const pts = parsePoints(url.searchParams.get('points'));
        if (!pts.length) return json(400, { ok: false, error: 'points=lat,lon;lat,lon mangler' });
        const settled = await Promise.allSettled(pts.map(([a, o]) => forecastFor(a, o)));
        const points = settled.filter(s => s.status === 'fulfilled').map(s => s.value);
        if (!points.length) return json(502, { ok: false, error: 'Værtjenestene svarer ikke' });
        return json(200, { ok: true, t: Date.now(), points });
      }
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
      const file = path.resolve(ROOT, rel);
      if (!file.startsWith(ROOT + path.sep)) return json(403, { ok: false });
      let body;
      try { body = await readFile(file); } catch { return json(404, { ok: false, error: 'Finnes ikke' }); }
      const type = MIME[path.extname(file)] || 'application/octet-stream';
      const headers = { 'Content-Type': /^image/.test(type) ? type : `${type}; charset=utf-8`, 'Cache-Control': 'no-cache' };
      if (!/^image/.test(type) && /gzip/.test(req.headers['accept-encoding'] || '')) {
        if (!zipped.has(file)) zipped.set(file, gzipSync(body));
        body = zipped.get(file);
        headers['Content-Encoding'] = 'gzip';
      }
      res.writeHead(200, headers);
      res.end(body);
    } catch (err) {
      console.error(err);
      json(500, { ok: false, error: 'Serverfeil' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = process.env.PORT || 8787;
  createApp().listen(port, () => console.log(`Regatta ${VERSION} på port ${port}`));
}
