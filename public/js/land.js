// Hindringer: kystlinje fra OpenStreetMap og grunner under 2,5 m fra Kartverkets
// sjøkartdata. Tidevann og ukartlagte steiner er ikke med.
const CELL = 500; // 0.005 grader i 1e5-enheter

export function makeLand(data, depth = null) {
  const E = data.scale;
  const [s, w, n, e] = data.bbox;
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const M = 111195 / E; // meter per enhet (bredde)
  const segs = [];
  const grid = new Map();
  const rockGrid = new Map();
  const key = (i, j) => i * 100000 + j;

  const coastLines = data.lines.length;
  let coastSegs = 0;
  for (const [n, flat] of [...data.lines, ...(depth?.lines || [])].entries()) {
    if (n === coastLines) coastSegs = segs.length;
    let la = 0, lo = 0, pa, po;
    for (let i = 0; i < flat.length; i += 2) {
      la += flat[i]; lo += flat[i + 1];
      if (i) {
        const id = segs.length;
        segs.push([po * k * M, pa * M, lo * k * M, la * M]);
        for (let a = Math.floor(Math.min(pa, la) / CELL); a <= Math.floor(Math.max(pa, la) / CELL); a++) {
          for (let o = Math.floor(Math.min(po, lo) / CELL); o <= Math.floor(Math.max(po, lo) / CELL); o++) {
            const c = key(a, o);
            if (!grid.has(c)) grid.set(c, []);
            grid.get(c).push(id);
          }
        }
      }
      pa = la; po = lo;
    }
  }
  if (!depth?.lines.length) coastSegs = segs.length;
  for (const [la, lo] of [...(data.rocks || []), ...(depth?.points || [])]) {
    const c = key(Math.floor(la / CELL), Math.floor(lo / CELL));
    if (!rockGrid.has(c)) rockGrid.set(c, []);
    rockGrid.get(c).push([lo * k * M, la * M]);
  }

  const toXY = p => [p[1] * E * k * M, p[0] * E * M];

  function* cells(a, b, pad) {
    const p = pad / M / CELL; // margin i celler
    const i0 = Math.floor((Math.min(a[0], b[0]) * E) / CELL - p), i1 = Math.floor((Math.max(a[0], b[0]) * E) / CELL + p);
    const j0 = Math.floor((Math.min(a[1], b[1]) * E) / CELL - p / k), j1 = Math.floor((Math.max(a[1], b[1]) * E) / CELL + p / k);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) yield key(i, j);
  }

  function pointSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len)) : 0;
    return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
  }

  const side = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  function crosses(a, b, s) {
    return side(a[0], a[1], b[0], b[1], s[0], s[1]) * side(a[0], a[1], b[0], b[1], s[2], s[3]) < 0 &&
      side(s[0], s[1], s[2], s[3], a[0], a[1]) * side(s[0], s[1], s[2], s[3], b[0], b[1]) < 0;
  }

  return {
    hasDepth: !!depth,

    /** Ligger punktet i et område grunnere enn grensen? (stråle mot øst, partall/oddetall) */
    isShallow(p) {
      if (!depth) return false;
      const P = toXY(p), i = Math.floor((p[0] * E) / CELL), seen = new Set();
      let inside = false;
      for (let j = Math.floor((p[1] * E) / CELL); j <= Math.floor((e * E) / CELL) + 1; j++) {
        for (const id of grid.get(key(i, j)) || []) {
          if (id < coastSegs || seen.has(id)) continue;
          seen.add(id);
          const [x1, y1, x2, y2] = segs[id];
          if ((y1 > P[1]) !== (y2 > P[1]) && P[0] < x1 + ((P[1] - y1) * (x2 - x1)) / (y2 - y1)) inside = !inside;
        }
      }
      return inside;
    },

    covers: p => p[0] >= s && p[0] <= n && p[1] >= w && p[1] <= e,

    /**
     * Er strekket a-b fritt? margin = klaring til land i meter. Klaringen
     * slippes nær endepunkter oppgitt i `near` (merker som ligger tett på land).
     * shallowOk = ignorer grunner (siste utvei når ingen dyp rute finnes).
     */
    clear(a, b, margin = 0, near = [], shallowOk = false) {
      const A = toXY(a), B = toXY(b);
      const nearXY = near.map(toXY);
      const exempt = (x, y) => nearXY.some(q => Math.hypot(q[0] - x, q[1] - y) < margin * 3);
      const seen = new Set();
      for (const c of cells(a, b, margin)) {
        for (const id of grid.get(c) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const g = segs[id];
          const shoal = id >= coastSegs;
          if (shoal && shallowOk) continue;
          if (crosses(A, B, g)) {
            // Start eller merke inne på grunt vann: tillat kryssing helt inntil punktet
            if (!shoal || !nearXY.some(q => pointSegment(q[0], q[1], g[0], g[1], g[2], g[3]) < 60)) return false;
          }
          if (margin > 0) {
            for (const [x, y] of [[g[0], g[1]], [g[2], g[3]]]) {
              if (pointSegment(x, y, A[0], A[1], B[0], B[1]) < margin && !exempt(x, y)) return false;
            }
            if (pointSegment(B[0], B[1], g[0], g[1], g[2], g[3]) < margin && !exempt(B[0], B[1])) return false;
          }
        }
        for (const [x, y] of (shallowOk ? [] : rockGrid.get(c) || [])) {
          if (pointSegment(x, y, A[0], A[1], B[0], B[1]) < Math.max(margin, 20) && !exempt(x, y)) return false;
        }
      }
      return true;
    },

    /** OSM-konvensjon: land ligger til venstre for kystlinjens retning. */
    isLand(p) {
      const P = toXY(p);
      let best = Infinity, land = false;
      for (const c of cells(p, p, 600)) {
        for (const id of grid.get(c) || []) {
          if (id >= coastSegs) continue; // dybdelinjer er ikke kystlinje
          const g = segs[id];
          // Mål litt innenfor endepunktene så hjørner får riktig naboside
          const dx = g[2] - g[0], dy = g[3] - g[1];
          const d = pointSegment(P[0], P[1], g[0] + dx * 1e-3, g[1] + dy * 1e-3, g[2] - dx * 1e-3, g[3] - dy * 1e-3);
          if (d < best) { best = d; land = side(g[0], g[1], g[2], g[3], P[0], P[1]) > 0; }
        }
      }
      return land;
    },
  };
}

export const OPEN_WATER = { covers: () => false, clear: () => true, isLand: () => false, isShallow: () => false, hasDepth: false };
