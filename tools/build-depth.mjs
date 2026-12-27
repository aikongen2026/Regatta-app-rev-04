// Lager public/data/depth.json: områder og punkter grunnere enn LIMIT meter.
// Kilde: Kartverket «Sjøkart - Dybdedata» (CC BY 4.0), GML i EUREF89 UTM32, fra nedlasting.geonorge.no.
// Kjør: node --max-old-space-size=8000 tools/build-depth.mjs fil1.gml fil2.gml ...
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const LIMIT = 2.5, TOL = 8, E = 1e5;
const BBOX = [58.7, 9.6, 59.95, 11.35];

/** UTM sone 32 -> [lat, lon] (WGS84/ETRS89) */
function toLL(x, y) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const mu = y / k0 / (a * (1 - e2 / 4 - (3 * e2 ** 2) / 64 - (5 * e2 ** 3) / 256));
  const p = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu);
  const s = Math.sin(p), c = Math.cos(p), t = Math.tan(p) ** 2, C = ep2 * c * c;
  const N = a / Math.sqrt(1 - e2 * s * s), R = (a * (1 - e2)) / (1 - e2 * s * s) ** 1.5, D = (x - 500000) / (N * k0);
  const lat = p - ((N * Math.tan(p)) / R) * (D ** 2 / 2 - ((5 + 3 * t + 10 * C - 4 * C ** 2 - 9 * ep2) * D ** 4) / 24 + ((61 + 90 * t + 298 * C + 45 * t ** 2 - 252 * ep2 - 3 * C ** 2) * D ** 6) / 720);
  const lon = (D - ((1 + 2 * t + C) * D ** 3) / 6 + ((5 - 2 * C + 28 * t - 3 * C ** 2 + 8 * ep2 + 24 * t ** 2) * D ** 5) / 120) / c;
  return [(lat * 180) / Math.PI, 9 + (lon * 180) / Math.PI];
}
const inBox = ([la, lo]) => la >= BBOX[0] && la <= BBOX[2] && lo >= BBOX[1] && lo <= BBOX[3];

const edges = new Map(), nodes = new Map(), points = [];
const node = (x, y) => {
  const k = `${Math.round(x * 2)},${Math.round(y * 2)}`;
  let n = nodes.get(k);
  if (!n) { n = { id: nodes.size, x, y, adj: [] }; nodes.set(k, n); }
  return n;
};
function addRing(list) {
  const v = list.split(' ').map(Number);
  let prev = node(v[0], v[1]);
  for (let i = 2; i + 1 < v.length; i += 2) {
    const next = node(v[i], v[i + 1]);
    if (next !== prev) {
      const k = prev.id < next.id ? `${prev.id}:${next.id}` : `${next.id}:${prev.id}`;
      const e = edges.get(k);
      if (e) e.count++; else edges.set(k, { a: prev, b: next, count: 1 });
    }
    prev = next;
  }
}

for (const file of process.argv.slice(2)) {
  let type = null, rings = [], pos = null, depth = null, n = 0;
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    const start = line.match(/<app:(Dybdeareal|Tørrfall|IkkeKartlagtSjømåltOmr|Grunne|Skjær|Dybdepunkt) gml:id/);
    if (start) { type = start[1]; rings = []; pos = null; depth = null; continue; }
    if (!type) continue;
    let m;
    if ((m = line.match(/<gml:posList[^>]*>([^<]+)</))) rings.push(m[1].trim());
    else if ((m = line.match(/<gml:pos[^>L]*>([^<]+)</))) pos = m[1].trim();
    else if ((m = line.match(/<app:(?:minimumsdybde|dybde)>([^<]+)</))) depth = Number(m[1]);
    else if (line.includes(`</app:${type}>`)) {
      const shallow = depth === null || depth < LIMIT;
      if (type === 'Tørrfall' || type === 'IkkeKartlagtSjømåltOmr' || (type === 'Dybdeareal' && shallow)) { rings.forEach(addRing); n++; }
      else if (pos && (type === 'Skjær' || (type !== 'Dybdeareal' && shallow))) {
        const p = toLL(...pos.split(' ').map(Number));
        if (inBox(p)) points.push([Math.round(p[0] * E), Math.round(p[1] * E)]);
      }
      type = null;
    }
  }
  console.log(file.split(/[\\/]/).pop(), n, 'grunne flater');
}

// Kanter som deles av to grunne flater ligger inne i grunna og kan fjernes
const keep = [...edges.values()].filter(e => e.count === 1);
for (const e of keep) { e.a.adj.push(e); e.b.adj.push(e); }

function simplify(pts) {
  const keepIdx = new Set([0, pts.length - 1]), stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const dx = pts[b].x - pts[a].x, dy = pts[b].y - pts[a].y, len = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const t = len ? Math.max(0, Math.min(1, ((pts[i].x - pts[a].x) * dx + (pts[i].y - pts[a].y) * dy) / len)) : 0;
      const d = Math.hypot(pts[i].x - pts[a].x - t * dx, pts[i].y - pts[a].y - t * dy);
      if (d > max) { max = d; idx = i; }
    }
    if (max > TOL) { keepIdx.add(idx); stack.push([a, idx], [idx, b]); }
  }
  return [...keepIdx].sort((a, b) => a - b).map(i => pts[i]);
}

const lines = [];
function walk(start) {
  const chain = [start];
  let at = start;
  for (;;) {
    let e;
    while ((e = at.adj.pop()) && e.used);
    if (!e) break;
    e.used = true;
    at = e.a === at ? e.b : e.a;
    chain.push(at);
  }
  if (chain.length < 2) return;
  const ll = simplify(chain).map(p => toLL(p.x, p.y));
  if (!ll.some(inBox)) return;
  let pla = 0, plo = 0;
  const flat = [];
  for (const [la, lo] of ll) {
    const a = Math.round(la * E), o = Math.round(lo * E);
    flat.push(a - pla, o - plo); pla = a; plo = o;
  }
  lines.push(flat);
}
for (const n of nodes.values()) while (n.adj.some(e => !e.used)) walk(n);

await writeFile(new URL('../public/data/depth.json', import.meta.url),
  JSON.stringify({ limit: LIMIT, scale: E, source: 'Kartverket Sjøkart - Dybdedata (CC BY 4.0)', built: new Date().toISOString().slice(0, 10), lines, points }));
console.log(`${lines.length} linjer, ${points.length} punkter`);
