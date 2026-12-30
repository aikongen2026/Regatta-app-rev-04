// Statisk app + værproxy. Ruting skjer i appen, ikke her.
// Vind: MET Norway (locationforecast). Strøm/bølger: MET Norway (oceanforecast).
// Open-Meteo gir en andre modell (DWD ICON) til sammenligning, og er reserve hvis MET ikke svarer.
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { imageEnabled, readCourseImage } from './courseimage.mjs';

export const VERSION = '36.22.0';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const UA = process.env.MET_USER_AGENT || `RegattaApp/${VERSION}`;
const MET_CACHE = 30 * 60000; // MET ber om minst 30 min mellom like oppslag i Norden
const HOURS = 48; // så en banebriefing kan lages dagen før

const cache = new Map();
async function getJson(url, ttlMs = 10 * 60000, headers = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < ttlMs) return hit.data;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(9000) });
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
  const d = await getJson(`https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${lat}&lon=${lon}`, MET_CACHE);
  return within(d.properties.timeseries.map(r => ({
    t: Date.parse(r.time),
    ws: r.data.instant.details.wind_speed,
    wd: r.data.instant.details.wind_from_direction,
    gust: r.data.instant.details.wind_speed_of_gust ?? null,
  })));
}

async function metSea(lat, lon) {
  const d = await getJson(`https://api.met.no/weatherapi/oceanforecast/2.0/complete?lat=${lat}&lon=${lon}`, MET_CACHE);
  return within(d.properties.timeseries.map(r => {
    const x = r.data.instant.details;
    return { t: Date.parse(r.time), cs: x.sea_water_speed, cd: x.sea_water_to_direction, wh: x.sea_surface_wave_height, wfrom: x.sea_surface_wave_from_direction };
  }));
}

async function openMeteoWind(lat, lon, model = '') {
  const d = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms&timeformat=unixtime&forecast_days=3${model && `&models=${model}`}`, model ? 30 * 60000 : undefined);
  const h = d.hourly;
  return within(h.time.map((t, i) => ({ t: t * 1000, ws: h.wind_speed_10m[i], wd: h.wind_direction_10m[i], gust: h.wind_gusts_10m[i] }))
    .filter(r => Number.isFinite(r.ws) && Number.isFinite(r.wd)));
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
  // Den andre modellen må velges eksplisitt: Open-Meteos standard bruker METs egen modell i Norge
  const second = openMeteoWind(lat, lon, 'icon_seamless').catch(() => []);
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
  const alt = await second;
  return { lat: Number(lat), lon: Number(lon), source, sea: sea.length > 0, series: mergeSea(wind, sea), ...(alt.length && { alt: mergeSea(alt, sea) }) };
}

/** Vinden akkurat nå (MET nowcast, oppdateres ca. hvert 5. minutt). Modell justert med målinger. */
export async function windNow(lat, lon) {
  const d = await getJson(`https://api.met.no/weatherapi/nowcast/2.0/complete?lat=${lat}&lon=${lon}`, 60000);
  const r = d.properties.timeseries[0], x = r.data.instant.details;
  if (!Number.isFinite(x.wind_speed) || !Number.isFinite(x.wind_from_direction)) throw new Error('mangler vind');
  return { t: Date.parse(r.time), lat: Number(lat), lon: Number(lon), tws: x.wind_speed, twd: x.wind_from_direction, gust: x.wind_speed_of_gust ?? null };
}

// Målte verdier fra MET-stasjoner (Frost). Krever FROST_CLIENT_ID i miljøet.
export function latestWind(sources, observations) {
  const found = new Map();
  for (const row of [...(observations?.data || [])].sort((a, b) => Date.parse(b.referenceTime) - Date.parse(a.referenceTime))) {
    const id = row.sourceId.split(':')[0], t = Date.parse(row.referenceTime);
    const s = found.get(id) || { t: null, ws: null, wd: null, gust: null };
    for (const o of row.observations) {
      if (o.elementId === 'wind_speed' && s.ws == null) Object.assign(s, { ws: o.value, t, res: o.timeResolution });
      else if (o.elementId === 'wind_from_direction' && s.wd == null && (s.t == null || s.t === t)) s.wd = o.value;
      else if (o.elementId.startsWith('max(wind_speed_of_gust') && s.gust == null && (s.t == null || s.t === t)) s.gust = o.value;
    }
    found.set(id, s);
  }
  return (sources?.data || []).filter(x => found.get(x.id)?.ws != null).map(x => ({
    id: x.id, name: x.name, lat: x.geometry.coordinates[1], lon: x.geometry.coordinates[0],
    km: x.distance != null ? Math.round(x.distance * 10) / 10 : null, ...found.get(x.id),
  }));
}

export async function stationsNear(lat, lon) {
  const auth = { Authorization: `Basic ${Buffer.from(`${process.env.FROST_CLIENT_ID}:`).toString('base64')}` };
  const sources = await getJson(`https://frost.met.no/sources/v0.jsonld?types=SensorSystem&geometry=${encodeURIComponent(`nearest(POINT(${lon} ${lat}))`)}&nearestmaxcount=20`, 24 * 3600000, auth);
  // Færder fyr er en åpen referanse for banen ved Hankø, og tas med selv om andre ligger nærmere
  const extra = sources.data.some(x => x.id === 'SN27500') ? null
    : await getJson('https://frost.met.no/sources/v0.jsonld?ids=SN27500', 24 * 3600000, auth).catch(() => null);
  const all = { data: [...sources.data, ...(extra?.data || [])] };
  const elements = 'wind_speed,wind_from_direction,max(wind_speed_of_gust PT10M),max(wind_speed_of_gust PT1H)';
  const obs = await getJson(`https://frost.met.no/observations/v0.jsonld?sources=${all.data.map(x => x.id).join(',')}&referencetime=latest&maxage=PT3H&elements=${encodeURIComponent(elements)}`, 4 * 60000, auth);
  const list = latestWind(all, obs), near = list.slice(0, 5);
  return [...near, ...list.slice(5).filter(x => x.id === 'SN27500')];
}

export function parsePoints(q) {
  const pts = String(q || '').split(';').map(s => s.split(',').map(Number))
    .filter(p => p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
  return pts.slice(0, 12).map(([a, o]) => [a.toFixed(3), o.toFixed(3)]); // MET: maks 4 desimaler
}

const internal = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) internal.addSubnet(net, bits, 'ipv4');
// IPv6: bare vanlige globale adresser (2000::/3) slippes gjennom
export const isPublic = ip => (isIP(ip) === 4 ? !internal.check(ip, 'ipv4') : isIP(ip) === 6 && /^[23]/.test(ip) && !/^(2001:0?:|2002:)/i.test(ip));

// Sjekken skjer i selve oppslaget, så adressen ikke kan byttes mellom sjekk og tilkobling
const safeLookup = (host, opts, cb) => lookup(host, { ...opts, all: true }, (err, list) => {
  if (err) return cb(err);
  if (!list.length || !list.every(a => isPublic(a.address))) return cb(new Error('ikke en offentlig adresse'));
  return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
});

const toText = html => html
  .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(td|th)>/gi, ' ')
  .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&(#x?[\da-f]+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n <= 0x10ffff ? String.fromCodePoint(n) : all; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', prime: '′', Prime: '″', rsquo: '’', rdquo: '”', ndash: '–', mdash: '—', oslash: 'ø', Oslash: 'Ø', aring: 'å', aelig: 'æ' }[e] ?? all;
  });

export function pageText(address, hops = 3) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(address); } catch { return reject(new Error('ugyldig adresse')); }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!/^https?:$/.test(url.protocol) || url.port || url.username || (isIP(host) && !isPublic(host))) return reject(new Error('adressen kan ikke brukes'));
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { lookup: safeLookup, headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(9000) }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return hops > 0 ? resolve(pageText(new URL(res.headers.location, url).href, hops - 1)) : reject(new Error('for mange videresendinger'));
      }
      const type = res.headers['content-type'] || '';
      if (res.statusCode !== 200) { res.destroy(); return reject(new Error(`siden svarte ${res.statusCode}`)); }
      if (/pdf/i.test(type)) { res.destroy(); return reject(new Error('adressen er en PDF, som ikke kan leses ennå')); }
      if (!/^text\/|xml|json/i.test(type)) { res.destroy(); return reject(new Error('adressen er ikke en tekstside')); }
      const chunks = [];
      let size = 0;
      res.on('data', c => { if ((size += c.length) > 2e6) req.destroy(new Error('siden er for stor')); else chunks.push(c); });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString(/8859-1|1252/i.test(type) ? 'latin1' : 'utf8');
        resolve(/html/i.test(type) ? toText(body) : body);
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Leser en JSON-kropp med øvre grense. */
function readJson(req, limit = 6e6) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => { if ((size += c.length) > limit) { reject(Object.assign(new Error('Bildet er for stort'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(Object.assign(new Error('Ugyldig forespørsel'), { status: 400 })); } });
    req.on('error', reject);
  });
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
      if (url.pathname === '/api/station') {
        const [p] = parsePoints(url.searchParams.get('point'));
        if (!p) return json(400, { ok: false, error: 'point=lat,lon mangler' });
        if (!process.env.FROST_CLIENT_ID) return json(200, { ok: false, error: 'Målestasjoner er ikke satt opp' });
        try { return json(200, { ok: true, stations: await stationsNear(...p) }); } catch (err) { return json(502, { ok: false, error: `Får ikke hentet målinger (${err.message})` }); }
      }
      if (url.pathname === '/api/page') {
        try { return json(200, { ok: true, text: await pageText(url.searchParams.get('url')) }); } catch (err) { return json(502, { ok: false, error: `Får ikke lest siden: ${err.message}` }); }
      }
      if (url.pathname === '/api/course-image') {
        if (req.method !== 'POST') return json(200, { ok: true, enabled: imageEnabled() });
        try {
          return json(200, { ok: true, ...(await readCourseImage(await readJson(req))) });
        } catch (err) {
          if (!err.status) console.error(err);
          return json(err.status || 500, { ok: false, error: err.status ? err.message : 'Serverfeil' });
        }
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
