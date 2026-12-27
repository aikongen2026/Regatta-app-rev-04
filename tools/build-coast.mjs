// Lager public/data/coast.json fra OpenStreetMap (© OpenStreetMap-bidragsytere, ODbL).
// Kjør: node tools/build-coast.mjs [sør vest nord øst]
import { writeFile } from 'node:fs/promises';

const [s, w, n, e] = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [58.7, 9.6, 59.95, 11.35];
const TOLERANCE_M = 6;
const query = `[out:json][timeout:300];(
  way["natural"="coastline"](${s},${w},${n},${e});
  node["seamark:type"="rock"](${s},${w},${n},${e});
  node["natural"="reef"](${s},${w},${n},${e});
);out geom;`;

const res = await fetch('https://overpass-api.de/api/interpreter', {
  method: 'POST',
  headers: { 'User-Agent': 'RegattaApp/36', 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'data=' + encodeURIComponent(query),
});
if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
const { elements, remark } = await res.json();
if (remark) throw new Error(`Overpass: ${remark}`);

// Douglas-Peucker i lokale meter
function simplify(pts) {
  if (pts.length < 3) return pts;
  const k = Math.cos((pts[0][0] * Math.PI) / 180);
  const xy = pts.map(([la, lo]) => [lo * 111320 * k, la * 111320]);
  const keep = new Set([0, pts.length - 1]);
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const [ax, ay] = xy[a], dx = xy[b][0] - ax, dy = xy[b][1] - ay;
    const len2 = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const t = len2 ? Math.max(0, Math.min(1, ((xy[i][0] - ax) * dx + (xy[i][1] - ay) * dy) / len2)) : 0;
      const d = Math.hypot(xy[i][0] - ax - t * dx, xy[i][1] - ay - t * dy);
      if (d > max) { max = d; idx = i; }
    }
    if (max > TOLERANCE_M) { keep.add(idx); stack.push([a, idx], [idx, b]); }
  }
  return [...keep].sort((a, b) => a - b).map(i => pts[i]);
}

const E = 1e5;
const lines = [], rocks = [];
for (const el of elements) {
  if (el.type === 'node') rocks.push([Math.round(el.lat * E), Math.round(el.lon * E)]);
  else if (el.geometry?.length > 1) {
    const pts = simplify(el.geometry.map(p => [p.lat, p.lon]));
    let pla = 0, plo = 0;
    const flat = [];
    for (const [la, lo] of pts) {
      const a = Math.round(la * E), o = Math.round(lo * E);
      flat.push(a - pla, o - plo);
      pla = a; plo = o;
    }
    lines.push(flat);
  }
}
await writeFile(new URL('../public/data/coast.json', import.meta.url),
  JSON.stringify({ bbox: [s, w, n, e], scale: E, source: 'OpenStreetMap (ODbL)', built: new Date().toISOString().slice(0, 10), lines, rocks }));
console.log(`${lines.length} kystlinjer, ${rocks.length} skjær`);
