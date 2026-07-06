import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 3000;
const R = 6371000;

const coastlinePath = path.join(__dirname, 'data', 'coastline-hanko.json');
const coastlineData = JSON.parse(await readFile(coastlinePath, 'utf8'));
const coastlineWays = Array.isArray(coastlineData.ways) ? coastlineData.ways : [];
const coarseLandPath = path.join(__dirname, 'data', 'land-polygons-hanko.json');
let coarseLandPolygons = [];

try {
  const coarseLandData = JSON.parse(await readFile(coarseLandPath, 'utf8'));
  coarseLandPolygons = Array.isArray(coarseLandData.polygons) ? coarseLandData.polygons : [];
} catch {
  coarseLandPolygons = [];
}

const osmLandPolygons = coastlineWays.filter(
  way => way.length >= 4 && way[0][0] === way[way.length - 1][0] && way[0][1] === way[way.length - 1][1]
);
const landPolygons = coarseLandPolygons.concat(osmLandPolygons);
const barrierLines = coarseLandPolygons.concat(coastlineWays);

const landPolygonData = landPolygons.map(poly => ({
  poly,
  minLat: Math.min(...poly.map(p => p[0])),
  maxLat: Math.max(...poly.map(p => p[0])),
  minLon: Math.min(...poly.map(p => p[1])),
  maxLon: Math.max(...poly.map(p => p[1]))
}));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function rad(deg) {
  return deg * Math.PI / 180;
}

function distance(lat1, lon1, lat2, lon2) {
  const p1 = rad(lat1);
  const p2 = rad(lat2);
  const dp = rad(lat2 - lat1);
  const dl = rad(lon2 - lon1);
  const x = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function pointDistance(a, b) {
  return distance(a[0], a[1], b[0], b[1]);
}

function interpolate(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t
  ];
}

function normalizeLatLon(value) {
  if (Array.isArray(value) && value.length >= 2) {
    const lat = Number(value[0]);
    const lon = Number(value[1]);
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      ? [lat, lon]
      : null;
  }

  const parts = String(value || '').split(',').map(Number);
  if (parts.length < 2) return null;

  const lat = parts[0];
  const lon = parts[1];

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  return [lat, lon];
}

function parseLatLon(value) {
  return normalizeLatLon(value);
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function xy(p) {
  return { x: p[1], y: p[0] };
}

const barrierSegments = barrierLines.flatMap(line => line.slice(1).map((p, i) => {
  const q = line[i];
  return {
    a: xy(q),
    b: xy(p),
    minX: Math.min(q[1], p[1]),
    maxX: Math.max(q[1], p[1]),
    minY: Math.min(q[0], p[0]),
    maxY: Math.max(q[0], p[0]),
    pa: q,
    pb: p
  };
}));

function orient(a, b, c) {
  const v = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return Math.abs(v) < 1e-12 ? 0 : (v > 0 ? 1 : -1);
}

function onSeg(a, b, c) {
  return (
    Math.min(a.x, c.x) - 1e-12 <= b.x &&
    b.x <= Math.max(a.x, c.x) + 1e-12 &&
    Math.min(a.y, c.y) - 1e-12 <= b.y &&
    b.y <= Math.max(a.y, c.y) + 1e-12
  );
}

function segCross(a, b, c, d) {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSeg(a, c, b)) return true;
  if (o2 === 0 && onSeg(a, d, b)) return true;
  if (o3 === 0 && onSeg(c, a, d)) return true;
  if (o4 === 0 && onSeg(c, b, d)) return true;

  return false;
}

function isLand(lat, lon) {
  return landPolygonData.some(({ poly, minLat, maxLat, minLon, maxLon }) => {
    if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) return false;

    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][1];
      const yi = poly[i][0];
      const xj = poly[j][1];
      const yj = poly[j][0];

      if (((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi)) {
        inside = !inside;
      }
    }

    return inside;
  });
}

function pointSegmentDistanceMeters(p, a, b) {
  const latScale = 111320;
  const lonScale = 111320 * Math.cos(rad(p[0]));
  const ax = (a[1] - p[1]) * lonScale;
  const ay = (a[0] - p[0]) * latScale;
  const bx = (b[1] - p[1]) * lonScale;
  const by = (b[0] - p[0]) * latScale;
  const vx = bx - ax;
  const vy = by - ay;
  const denom = vx * vx + vy * vy;

  if (denom <= 1e-9) return Math.hypot(ax, ay);

  const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / denom));
  return Math.hypot(ax + vx * t, ay + vy * t);
}

function nearCoastline(p, clearanceMeters) {
  if (clearanceMeters <= 0) return false;

  const degLatPad = clearanceMeters / 111320;
  const degLonPad = clearanceMeters / Math.max(20000, 111320 * Math.cos(rad(p[0])));

  for (const s of barrierSegments) {
    if (
      p[1] + degLonPad < s.minX ||
      p[1] - degLonPad > s.maxX ||
      p[0] + degLatPad < s.minY ||
      p[0] - degLatPad > s.maxY
    ) {
      continue;
    }

    if (pointSegmentDistanceMeters(p, s.pa, s.pb) < clearanceMeters) {
      return true;
    }
  }

  return false;
}

function isClearWater(p, clearanceMeters = 0) {
  return !isLand(p[0], p[1]) && !nearCoastline(p, clearanceMeters);
}

function crossesLand(a, b) {
  if (isLand(a[0], a[1]) || isLand(b[0], b[1])) return true;

  const A = xy(a);
  const B = xy(b);
  const minX = Math.min(A.x, B.x);
  const maxX = Math.max(A.x, B.x);
  const minY = Math.min(A.y, B.y);
  const maxY = Math.max(A.y, B.y);

  for (const s of barrierSegments) {
    if (
      maxX + 1e-12 < s.minX ||
      minX - 1e-12 > s.maxX ||
      maxY + 1e-12 < s.minY ||
      minY - 1e-12 > s.maxY
    ) {
      continue;
    }

    if (segCross(A, B, s.a, s.b)) return true;
  }

  return false;
}

function segmentIsSafe(a, b, clearanceMeters = 0) {
  if (!isClearWater(a, clearanceMeters) || !isClearWater(b, clearanceMeters)) return false;
  if (crossesLand(a, b)) return false;

  if (clearanceMeters > 0) {
    const length = pointDistance(a, b);
    const steps = Math.max(1, Math.ceil(length / Math.max(20, clearanceMeters)));
    for (let i = 1; i < steps; i++) {
      if (!isClearWater(interpolate(a, b, i / steps), clearanceMeters)) return false;
    }
  }

  return true;
}

function routeIsSafe(path, clearanceMeters = 0) {
  return (
    Array.isArray(path) &&
    path.length > 1 &&
    path.every(p => isClearWater(p, clearanceMeters)) &&
    path.slice(1).every((p, i) => segmentIsSafe(path[i], p, clearanceMeters))
  );
}

function snapToWater(point, clearanceMeters = 0) {
  if (isClearWater(point, clearanceMeters)) return point;

  const angles = [];
  for (let a = 0; a < 360; a += 12) angles.push(a);

  for (let radius = 10; radius <= 1600; radius += 10) {
    for (const angle of angles) {
      const dLat = Math.cos(rad(angle)) * radius / 111320;
      const dLon = Math.sin(rad(angle)) * radius / Math.max(20000, 111320 * Math.cos(rad(point[0])));
      const p = [point[0] + dLat, point[1] + dLon];
      if (isClearWater(p, clearanceMeters)) return p;
    }
  }

  return point;
}

function simplifyRoute(path, clearanceMeters = 0) {
  if (!Array.isArray(path) || path.length <= 2) return path || [];

  const out = [path[0]];
  let i = 0;

  while (i < path.length - 1) {
    let best = i + 1;

    for (let j = path.length - 1; j > i + 1; j--) {
      if (segmentIsSafe(path[i], path[j], clearanceMeters)) {
        best = j;
        break;
      }
    }

    out.push(path[best]);
    i = best;
  }

  return out;
}

function removeSoftDuplicates(route) {
  const out = [];
  for (const p of route) {
    if (!out.length || pointDistance(out[out.length - 1], p) > 1) {
      out.push(p);
    }
  }
  return out;
}

class MinHeap {
  constructor() {
    this.items = [];
  }

  push(item) {
    this.items.push(item);
    this.bubbleUp(this.items.length - 1);
  }

  pop() {
    if (!this.items.length) return null;
    const top = this.items[0];
    const last = this.items.pop();

    if (this.items.length && last) {
      this.items[0] = last;
      this.sinkDown(0);
    }

    return top;
  }

  bubbleUp(index) {
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.items[parent].f <= this.items[index].f) break;
      [this.items[parent], this.items[index]] = [this.items[index], this.items[parent]];
      index = parent;
    }
  }

  sinkDown(index) {
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;

      if (left < this.items.length && this.items[left].f < this.items[smallest].f) smallest = left;
      if (right < this.items.length && this.items[right].f < this.items[smallest].f) smallest = right;

      if (smallest === index) break;
      [this.items[smallest], this.items[index]] = [this.items[index], this.items[smallest]];
      index = smallest;
    }
  }

  get length() {
    return this.items.length;
  }
}

function searchWaterRoute(A, B, clearanceMeters, gridMeters, marginMeters) {
  const midLat = (A[0] + B[0]) / 2;
  const latPad = marginMeters / 111320;
  const lonPad = marginMeters / Math.max(20000, 111320 * Math.cos(rad(midLat)));

  const latMin = Math.min(A[0], B[0]) - latPad;
  const latMax = Math.max(A[0], B[0]) + latPad;
  const lonMin = Math.min(A[1], B[1]) - lonPad;
  const lonMax = Math.max(A[1], B[1]) + lonPad;

  const latMeters = Math.max(1, (latMax - latMin) * 111320);
  const lonMeters = Math.max(1, (lonMax - lonMin) * 111320 * Math.cos(rad(midLat)));
  const latN = Math.max(8, Math.min(110, Math.ceil(latMeters / gridMeters)));
  const lonN = Math.max(8, Math.min(110, Math.ceil(lonMeters / gridMeters)));

  const key = (i, j) => `${i},${j}`;
  const node = (i, j) => [
    latMin + (latMax - latMin) * i / latN,
    lonMin + (lonMax - lonMin) * j / lonN
  ];

  const walkCache = new Map();
  const walk = (i, j) => {
    if (i < 0 || j < 0 || i > latN || j > lonN) return false;
    const k = key(i, j);
    if (!walkCache.has(k)) walkCache.set(k, isClearWater(node(i, j), clearanceMeters));
    return walkCache.get(k);
  };

  const idx = p => [
    Math.max(0, Math.min(latN, Math.round((p[0] - latMin) / (latMax - latMin) * latN))),
    Math.max(0, Math.min(lonN, Math.round((p[1] - lonMin) / (lonMax - lonMin) * lonN)))
  ];

  const nearestIdx = (i0, j0) => {
    for (let r = 0; r <= Math.max(latN, lonN); r++) {
      for (let di = -r; di <= r; di++) {
        for (let dj = -r; dj <= r; dj++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          const i = i0 + di;
          const j = j0 + dj;
          if (walk(i, j)) return [i, j];
        }
      }
    }

    return null;
  };

  const start = nearestIdx(...idx(A));
  const goal = nearestIdx(...idx(B));
  if (!start || !goal) return null;

  const [si, sj] = start;
  const [gi, gj] = goal;
  const startKey = key(si, sj);
  const goalKey = key(gi, gj);
  const open = new MinHeap();
  const parent = new Map([[startKey, null]]);
  const distG = new Map([[startKey, 0]]);
  const seen = new Set();
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1]
  ];

  open.push({ i: si, j: sj, f: pointDistance(node(si, sj), B) });

  let expanded = 0;

  while (open.length) {
    const cur = open.pop();
    const ck = key(cur.i, cur.j);
    if (seen.has(ck)) continue;
    seen.add(ck);
    expanded++;

    if (ck === goalKey) {
      const path = [B];
      let k = ck;

      while (k) {
        const [i, j] = k.split(',').map(Number);
        path.push(node(i, j));
        k = parent.get(k);
      }

      path.push(A);
      const route = removeSoftDuplicates(simplifyRoute(path.reverse(), clearanceMeters));
      return routeIsSafe(route, clearanceMeters) ? { route, nodes: expanded, latN, lonN } : null;
    }

    const curPt = node(cur.i, cur.j);

    for (const [di, dj] of dirs) {
      const ni = cur.i + di;
      const nj = cur.j + dj;
      if (!walk(ni, nj)) continue;

      const to = node(ni, nj);
      if (!segmentIsSafe(curPt, to, clearanceMeters)) continue;

      const nk = key(ni, nj);
      let fromKey = ck;
      let fromPt = curPt;
      let baseG = distG.get(ck) || 0;
      const pk = parent.get(ck);

      if (pk) {
        const [pi, pj] = pk.split(',').map(Number);
        const pp = node(pi, pj);
        if (segmentIsSafe(pp, to, clearanceMeters)) {
          fromKey = pk;
          fromPt = pp;
          baseG = distG.get(pk) || 0;
        }
      }

      const ng = baseG + pointDistance(fromPt, to);

      if (ng < (distG.get(nk) ?? Infinity)) {
        parent.set(nk, fromKey);
        distG.set(nk, ng);
        open.push({ i: ni, j: nj, f: ng + pointDistance(to, B) });
      }
    }
  }

  return null;
}

function routeLength(route) {
  let length = 0;
  for (let i = 1; i < route.length; i++) {
    length += pointDistance(route[i - 1], route[i]);
  }
  return length;
}

export function computeSeaRoute(options = {}) {
  const originalFrom = normalizeLatLon(options.from);
  const originalTo = normalizeLatLon(options.to);

  if (!originalFrom || !originalTo) {
    return {
      ok: false,
      error: 'Mangler eller ugyldig from/to. Bruk format: ?from=59.2,10.7&to=59.3,10.8'
    };
  }

  const requestedClearance = clampNumber(options.clearance, 25, 0, 200);
  const gridMeters = clampNumber(options.grid, 45, 20, 180);
  const marginMeters = clampNumber(options.margin, 1200, 300, 5000);

  for (const clearance of [requestedClearance, Math.min(15, requestedClearance), 0]) {
    const from = snapToWater(originalFrom, clearance);
    const to = snapToWater(originalTo, clearance);
    const direct = [from, to];

    if (routeIsSafe(direct, clearance)) {
      return {
        ok: true,
        route: direct,
        points: direct.map(([lat, lon]) => ({ lat, lon })),
        source: clearance === requestedClearance ? 'direct-water' : 'direct-water-reduced-clearance',
        clearance,
        length: routeLength(direct)
      };
    }

    const result = searchWaterRoute(from, to, clearance, gridMeters, marginMeters);

    if (result?.route?.length > 1) {
      const simplified = removeSoftDuplicates(simplifyRoute(result.route, clearance));

      return {
        ok: true,
        route: simplified,
        points: simplified.map(([lat, lon]) => ({ lat, lon })),
        source: clearance === requestedClearance ? 'server-sea-route' : 'server-sea-route-reduced-clearance',
        clearance,
        nodes: result.nodes,
        grid: { lat: result.latN, lon: result.lonN },
        length: routeLength(simplified)
      };
    }
  }

  return {
    ok: false,
    route: [originalFrom, originalTo],
    points: [
      { lat: originalFrom[0], lon: originalFrom[1] },
      { lat: originalTo[0], lon: originalTo[1] }
    ],
    source: 'route-not-found',
    error: 'Fant ikke trygg sjørute innenfor valgt søkeområde'
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,OPTIONS',
    'access-control-allow-headers': 'content-type'
  });
  res.end(JSON.stringify(data));
}

const DEFAULT_WIND = Object.freeze({
  wind_speed_10m: 4.7,
  wind_direction_10m: 177,
  wind_gusts_10m: 4.7
});

const DEFAULT_MARINE = Object.freeze({
  ocean_current_velocity: 0.15,
  ocean_current_direction: 87,
  wave_height: 0.4,
  wave_direction: 180,
  wave_period: 0
});

const WEATHER_CACHE = new Map();
const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;
const WEATHER_STALE_TTL_MS = 60 * 60 * 1000;
const WEATHER_BACKOFF_MS = 90 * 1000;
const WEATHER_TIMEOUT_MS = 10 * 1000;
let openMeteoBackoffUntil = 0;

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'regatta-assistent/0.30 (+https://regatta-app.onrender.com)'
      }
    });

    if (!response.ok) {
      const err = new Error(`HTTP ${response.status} ${response.statusText}`);
      err.status = response.status;

      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : WEATHER_BACKOFF_MS;
        openMeteoBackoffUntil = Math.max(openMeteoBackoffUntil, Date.now() + waitMs);
      }

      throw err;
    }

    return response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function nearestHourlyCurrent(payload) {
  const current = payload?.current || {};
  const hourly = payload?.hourly;

  if (!hourly || !Array.isArray(hourly.time) || !hourly.time.length) {
    return current;
  }

  const now = Date.now();
  let bestIndex = 0;
  let bestDiff = Infinity;

  hourly.time.forEach((time, index) => {
    const timestamp = Date.parse(time);
    const diff = Number.isFinite(timestamp) ? Math.abs(timestamp - now) : Infinity;

    if (diff < bestDiff) {
      bestDiff = diff;
      bestIndex = index;
    }
  });

  const out = { ...current };

  for (const key of Object.keys(hourly)) {
    if (key === 'time') continue;
    if (out[key] == null && Array.isArray(hourly[key])) {
      out[key] = hourly[key][bestIndex];
    }
  }

  return out;
}

function normalizeMarineCurrent(marine, units = {}) {
  const out = { ...(marine || {}) };
  const unit = String(units.ocean_current_velocity || '').toLowerCase();

  if (
    Number.isFinite(out.ocean_current_velocity) &&
    (unit.includes('km/h') || unit.includes('kmh'))
  ) {
    out.ocean_current_velocity = out.ocean_current_velocity / 3.6;
  }

  return out;
}

function cloneWeatherPayload(data = {}) {
  return {
    ...data,
    wind: { ...DEFAULT_WIND, ...(data.wind || {}) },
    marine: { ...DEFAULT_MARINE, ...(data.marine || {}) }
  };
}

function weatherCacheKey(lat, lon) {
  return `${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
}

function cachedWeather(lat, lon, maxAgeMs = WEATHER_CACHE_TTL_MS) {
  const entry = WEATHER_CACHE.get(weatherCacheKey(lat, lon));

  if (!entry || Date.now() - entry.t > maxAgeMs) {
    return null;
  }

  return {
    ...cloneWeatherPayload(entry.data),
    cached: true,
    t: entry.t
  };
}

function rememberWeather(lat, lon, data) {
  WEATHER_CACHE.set(weatherCacheKey(lat, lon), {
    t: Date.now(),
    data: cloneWeatherPayload(data)
  });

  if (WEATHER_CACHE.size > 500) {
    const oldest = [...WEATHER_CACHE.entries()]
      .sort((a, b) => a[1].t - b[1].t)
      .slice(0, 100);

    for (const [key] of oldest) {
      WEATHER_CACHE.delete(key);
    }
  }
}

function weatherFallback(lat, lon, reason = 'Open-Meteo er midlertidig utilgjengelig') {
  const cached = cachedWeather(lat, lon, WEATHER_STALE_TTL_MS);

  if (cached) {
    return {
      ...cached,
      ok: true,
      source: 'route-api-open-meteo-cache',
      stale: true,
      warning: reason
    };
  }

  return {
    ok: true,
    lat,
    lon,
    wind: { ...DEFAULT_WIND },
    marine: { ...DEFAULT_MARINE },
    source: 'route-api-safe-fallback',
    stale: true,
    warning: reason,
    t: Date.now()
  };
}

function asPointPayloads(payload, count) {
  if (Array.isArray(payload)) {
    return payload;
  }

  return Array.from({ length: count }, () => payload || {});
}

function openMeteoWeatherUrl(lats, lons) {
  return (
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&wind_speed_unit=ms&timezone=auto&forecast_days=1&model=best_match`
  );
}

function openMeteoMarineUrl(lats, lons) {
  return (
    `https://marine-api.open-meteo.com/v1/marine?latitude=${lats}&longitude=${lons}` +
    `&current=ocean_current_velocity,ocean_current_direction,wave_height,wave_direction,wave_period` +
    `&hourly=ocean_current_velocity,ocean_current_direction,wave_height,wave_direction,wave_period` +
    `&timezone=auto&forecast_days=1&model=best_match`
  );
}

function rejectedReason(result) {
  if (result.status !== 'rejected') {
    return '';
  }

  return result.reason?.message || 'Ukjent API-feil';
}

async function getWeatherGrid(points) {
  const fresh = points.map(point => cachedWeather(point.lat, point.lon));

  if (fresh.every(Boolean)) {
    return fresh.map((row, index) => ({
      lat: points[index].lat,
      lon: points[index].lon,
      ...row,
      source: 'route-api-open-meteo-cache'
    }));
  }

  if (Date.now() < openMeteoBackoffUntil) {
    return points.map(point =>
      weatherFallback(point.lat, point.lon, 'Open-Meteo rate-limit: bruker cache/fallback en kort stund')
    );
  }

  const lats = points.map(point => Number(point.lat).toFixed(5)).join(',');
  const lons = points.map(point => Number(point.lon).toFixed(5)).join(',');

  const [weatherResult, marineResult] = await Promise.allSettled([
    fetchJson(openMeteoWeatherUrl(lats, lons)),
    fetchJson(openMeteoMarineUrl(lats, lons))
  ]);

  const weatherOk = weatherResult.status === 'fulfilled';
  const marineOk = marineResult.status === 'fulfilled';
  const reason = [rejectedReason(weatherResult), rejectedReason(marineResult)].filter(Boolean).join(' / ');

  if (!weatherOk && !marineOk) {
    return points.map(point => weatherFallback(point.lat, point.lon, reason || 'Open-Meteo svarte ikke'));
  }

  const weatherRows = asPointPayloads(weatherOk ? weatherResult.value : null, points.length);
  const marineRows = asPointPayloads(marineOk ? marineResult.value : null, points.length);

  return points.map((point, index) => {
    const cached = fresh[index];
    const wind = weatherOk
      ? nearestHourlyCurrent(weatherRows[index] || {})
      : cached?.wind || DEFAULT_WIND;

    const marine = marineOk
      ? normalizeMarineCurrent(
        nearestHourlyCurrent(marineRows[index] || {}),
        marineRows[index]?.current_units || marineRows[index]?.hourly_units || {}
      )
      : cached?.marine || DEFAULT_MARINE;

    const row = {
      ok: true,
      lat: point.lat,
      lon: point.lon,
      wind: { ...DEFAULT_WIND, ...wind },
      marine: { ...DEFAULT_MARINE, ...marine },
      source: weatherOk && marineOk ? 'route-api-open-meteo-bulk' : 'route-api-open-meteo-partial',
      partial: !(weatherOk && marineOk),
      warning: reason || undefined,
      t: Date.now()
    };

    rememberWeather(point.lat, point.lon, row);
    return row;
  });
}

async function getWeather(lat, lon) {
  const [row] = await getWeatherGrid([{ lat, lon }]);
  return row;
}

async function serveStatic(req, res, pathname) {
  let safePath = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  safePath = safePath.replace(/^\/+/, '');

  const filePath = path.resolve(ROOT, safePath);

  if (!filePath.startsWith(ROOT) || !existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const body = await readFile(filePath);

  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
  });

  res.end(body);
}

export function createRegattaServer() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET,OPTIONS',
          'access-control-allow-headers': 'content-type'
        });
        res.end();
        return;
      }

      if (url.pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'regatta-route-api',
          version: '35.0.0',
          appVersion: '2026-07-05-v35-orange-future-polar-router',
          routeEngine: 'hanko-coastline-a-star',
          t: Date.now()
        });
        return;
      }

      if (url.pathname === '/route') {
        const result = computeSeaRoute({
          from: parseLatLon(url.searchParams.get('from')),
          to: parseLatLon(url.searchParams.get('to')),
          clearance: url.searchParams.get('clearance'),
          grid: url.searchParams.get('grid'),
          margin: url.searchParams.get('margin')
        });

        sendJson(res, result.ok ? 200 : 422, result);
        return;
      }

      if (url.pathname === '/weather') {
        const lat = Number(url.searchParams.get('lat'));
        const lon = Number(url.searchParams.get('lon'));

        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          sendJson(res, 400, {
            ok: false,
            error: 'Mangler eller ugyldig lat/lon'
          });
          return;
        }

        sendJson(res, 200, await getWeather(lat, lon));
        return;
      }

      if (url.pathname === '/weather-grid') {
        const lats = String(url.searchParams.get('lats') || '')
          .split(',')
          .filter(Boolean)
          .map(Number);

        const lons = String(url.searchParams.get('lons') || '')
          .split(',')
          .filter(Boolean)
          .map(Number);

        if (
          !lats.length ||
          lats.length !== lons.length ||
          lats.some(n => !Number.isFinite(n)) ||
          lons.some(n => !Number.isFinite(n))
        ) {
          sendJson(res, 400, {
            ok: false,
            error: 'Ugyldig lats/lons. Bruk format: ?lats=59.2,59.3&lons=10.7,10.8'
          });
          return;
        }

        const points = await getWeatherGrid(
          lats.map((lat, index) => ({
            lat,
            lon: lons[index]
          }))
        );

        sendJson(res, 200, {
          ok: true,
          points,
          source: 'route-api-open-meteo-grid',
          t: Date.now()
        });
        return;
      }

      await serveStatic(req, res, url.pathname);
    } catch (err) {
      console.error(err);
      sendJson(res, 500, {
        ok: false,
        error: err?.message || 'Serverfeil'
      });
    }
  });
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href;

if (isMain) {
  createRegattaServer().listen(PORT, () => {
    console.log(`Regatta app v35 live on port ${PORT}`);
  });
}
