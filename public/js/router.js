// Tidsoptimal ruting: A*-søk over posisjon og tid med polar, strøm, bølger,
// land og kostnad for slag/jibb. Alle ETA-er kommer fra én og samme integrator.
import { frame, angDiff, norm, dirOf, vec, rad, clamp, distance, KN } from './geo.js';
import { polarAt, waveFactor } from './polar.js';
import { OPEN_WATER } from './land.js';
import { overWater } from './wind.js';

export const DEFAULTS = { polar: 'orc', tackPenalty: 12, gybePenalty: 8, margin: 30, performance: 1 };


function context(start, field, opts) {
  const o = { ...DEFAULTS, ...opts };
  const land = o.land || OPEN_WATER;
  const F = frame(start[0], start[1]);
  const cache = new Map();

  // Værprøve, mellomlagret i ruter på ~150 m / 2 min
  function sample(x, y, t) {
    const key = `${Math.round(x / 150)},${Math.round(y / 150)},${Math.round(t / 120000)}`;
    let s = cache.get(key);
    if (!s) {
      const [lat, lon] = F.toLL(x, y);
      s = overWater(field.sample(lat, lon, t)); // polaren gjelder vinden mot vannet
      s.polar = polarAt(o.polar, s.tws);
      cache.set(key, s);
    }
    return s;
  }

  /** Fart over grunn for en styrt kurs (gjennom vann). null = ikke seilbar. */
  function velocity(heading, s, tolerance = 0) {
    const twa = angDiff(heading, s.twd);
    const v = s.polar.speed(twa, tolerance) * o.performance * waveFactor(heading, s) * KN;
    if (v <= 0.02) return null;
    const u = vec(heading, v);
    return { x: u[0] + s.cur[0], y: u[1] + s.cur[1], heading: norm(heading), twa };
  }

  /** Styrt kurs som gir ønsket kurs over grunn (holder av for strøm) */
  function courseToSteer(cog, s, tolerance) {
    let h = cog, v = null;
    for (let i = 0; i < 6; i++) {
      v = velocity(h, s, 90); // finn kursen først, sjekk seilbarhet etterpå
      if (!v) return null;
      const err = angDiff(cog, dirOf(v.x, v.y));
      if (Math.abs(err) < 0.3) break;
      h = norm(h + err);
    }
    const res = velocity(h, s, tolerance);
    return res && Math.abs(angDiff(cog, dirOf(res.x, res.y))) < 3 ? res : null;
  }

  const clear = (a, b, near) => land.clear(F.toLL(a[0], a[1]), F.toLL(b[0], b[1]), o.margin, near, o.shallowOk);

  return { o, F, sample, velocity, courseToSteer, clear };
}

const tackOf = twa => (twa >= 0 ? -1 : 1); // +1 styrbord halser (vind fra styrbord), -1 babord
// Sekunder tapt når vi bytter halser inn på et bord: slag mot vinden, jibb med vinden
const turnCost = (ctx, twa) => (Math.abs(twa) < 90 ? ctx.o.tackPenalty : ctx.o.gybePenalty);

/** Seil rett linje over grunn fra a til b. Returnerer null hvis ikke mulig. */
function fetchTo(ctx, a, b, t, near, step) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (len < 1) return { t, first: null, last: null };
  if (!ctx.clear(a, b, near)) return null;
  const cog = dirOf(dx, dy);
  let done = 0, time = t, first = null, last = null;
  while (done < len - 0.5) {
    const s = ctx.sample(a[0] + (dx * done) / len, a[1] + (dy * done) / len, time);
    const v = ctx.courseToSteer(cog, s, 1.5);
    if (!v) return null;
    const sog = v.x * Math.sin(rad(cog)) + v.y * Math.cos(rad(cog));
    if (sog < 0.05) return null;
    const d = Math.min(len - done, sog * step);
    done += d;
    time += (d / sog) * 1000;
    const seg = { heading: v.heading, cog, twa: v.twa, sog };
    first ||= seg; last = seg;
  }
  return { t: time, first, last };
}

/** To bord (kryss eller lens) fra p til target, med layline-geometri. */
function twoBoards(ctx, p, target, t, tack, near, step) {
  const s = ctx.sample(p[0], p[1], t);
  const out = [];
  const tx = target[0] - p[0], ty = target[1] - p[1];
  for (const angle of [s.polar.beat, s.polar.gybe]) {
    const A = ctx.velocity(s.twd + angle, s), B = ctx.velocity(s.twd - angle, s);
    if (!A || !B) continue;
    for (const [u, v] of [[A, B], [B, A]]) {
      const det = u.x * v.y - v.x * u.y;
      if (Math.abs(det) < 1e-6) continue;
      const a = (tx * v.y - v.x * ty) / det, b = (u.x * ty - tx * u.y) / det; // sekunder
      if (!(a > 4 && b > 4)) continue;
      const turn = [p[0] + u.x * a, p[1] + u.y * a];
      const leg1 = fetchTo(ctx, p, turn, t, near, step);
      if (!leg1?.first) continue;
      const penalty = angle < 90 ? ctx.o.tackPenalty : ctx.o.gybePenalty;
      const extra = tack && tackOf(leg1.first.twa) !== tack ? penalty : 0;
      const leg2 = fetchTo(ctx, turn, target, leg1.t + (penalty + extra) * 1000, near, step);
      if (!leg2?.first) continue;
      out.push({ t: leg2.t, via: [{ p: turn, t: leg1.t, seg: leg1.first }, { p: target, t: leg2.t, seg: leg2.first }] });
    }
  }
  return out;
}

class Heap {
  a = [];
  push(n) {
    const a = this.a; let i = a.push(n) - 1;
    while (i) { const p = (i - 1) >> 1; if (a[p].f <= n.f) break; a[i] = a[p]; i = p; }
    a[i] = n;
  }
  pop() {
    const a = this.a, top = a[0], n = a.pop();
    if (a.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1].f < a[c].f) c++;
        if (a[c].f >= n.f) break;
        a[i] = a[c]; i = c;
      }
      a[i] = n;
    }
    return top;
  }
}

function search(ctx, start, target, t0, tack0, firstTack, fine = false) {
  const near = [ctx.F.toLL(start[0], start[1]), ctx.F.toLL(target[0], target[1])];
  const dist = Math.hypot(target[0] - start[0], target[1] - start[1]);
  const s0 = ctx.sample(start[0], start[1], t0);
  const typical = Math.max(0.6, s0.polar.beatSpeed * KN * 0.8);
  const vmax = Math.max(s0.polar.target(100), s0.polar.target(130), 1) * KN * 1.25 + Math.hypot(...s0.cur);
  // fine = tett søk for trange skjærgårdsløp
  const dt = fine ? clamp(dist / typical / 120, 8, 45) : clamp(dist / typical / 30, 8, 600);
  const cell = Math.max(8, typical * dt * 0.45);
  const step = Math.max(10, dt);
  const maxNodes = ctx.o.maxNodes || (fine ? 60000 : 9000);

  let best = null;
  const allowed = tack => !firstTack || tack === firstTack;
  const consider = (node, t, via) => {
    if (best && t >= best.t) return;
    if (node.parent === null && !allowed(tackOf(via[0].seg.twa))) return;
    best = { t, node, via };
  };

  const open = new Heap(), seen = new Map();
  const h = p => (Math.hypot(target[0] - p[0], target[1] - p[1]) / vmax) * 1000;
  open.push({ p: start, t: t0, tack: tack0, parent: null, seg: null, f: t0 + h(start) });
  let expanded = 0;

  while (open.a.length && expanded < maxNodes) {
    const node = open.pop();
    if (best && node.f >= best.t) break;
    expanded++;

    // Kan vi nå merket herfra, rett eller med ett slag/jibb?
    const toMark = Math.hypot(target[0] - node.p[0], target[1] - node.p[1]);
    if (!node.parent || expanded % 3 === 0 || toMark < typical * dt * 3) {
      const direct = fetchTo(ctx, node.p, target, node.t, near, step);
      if (direct?.first) {
        const pen = node.tack && tackOf(direct.first.twa) !== node.tack
          ? (Math.abs(direct.first.twa) < 90 ? ctx.o.tackPenalty : ctx.o.gybePenalty) : 0;
        consider(node, direct.t + pen * 1000, [{ p: target, t: direct.t + pen * 1000, seg: direct.first }]);
      }
      for (const c of twoBoards(ctx, node.p, target, node.t, node.tack, near, step)) consider(node, c.t, c.via);
    }

    const s = ctx.sample(node.p[0], node.p[1], node.t);
    const headings = [];
    for (const side of [1, -1]) {
      headings.push(s.twd + side * s.polar.beat, s.twd + side * s.polar.gybe);
      for (let a = Math.ceil(s.polar.beat / 7) * 7; a < s.polar.gybe - 2; a += 7) headings.push(s.twd + side * a);
    }
    for (const heading of headings) {
      const v = ctx.velocity(heading, s);
      if (!v) continue;
      const tack = tackOf(v.twa);
      if (!node.parent && !allowed(tack)) continue;
      const turn = node.tack && tack !== node.tack ? (Math.abs(v.twa) < 90 ? ctx.o.tackPenalty : ctx.o.gybePenalty) : 0;
      const run = Math.max(dt - turn, dt * 0.3);
      const p = [node.p[0] + v.x * run, node.p[1] + v.y * run];
      const t = node.t + (run + turn) * 1000;
      const f = t + h(p);
      if (best && f >= best.t) continue;
      const key = `${Math.round(p[0] / cell)},${Math.round(p[1] / cell)},${tack}`;
      const prev = seen.get(key);
      if (prev !== undefined && prev <= t + 500) continue;
      if (!ctx.clear(node.p, p, near)) continue;
      seen.set(key, t);
      open.push({ p, t, tack, parent: node, seg: { heading: v.heading, cog: dirOf(v.x, v.y), twa: v.twa, sog: Math.hypot(v.x, v.y) }, f });
    }
  }
  if (!best) return null;

  const path = [];
  for (let n = best.node; n; n = n.parent) path.unshift({ p: n.p, t: n.t, seg: n.seg });
  path.push(...best.via);
  return smooth(ctx, path, tack0, near, step, firstTack);
}

/** Fjern sikksakk: erstatt delstrekk med rett linje når det ikke taper tid. */
function smooth(ctx, path, tack0, near, step, firstTack) {
  let i = 0;
  while (i < path.length - 2) {
    let replaced = false;
    for (let j = path.length - 1; j > i + 1 && !replaced; j--) {
      const r = fetchTo(ctx, path[i].p, path[j].p, path[i].t, near, step);
      if (!r?.first) continue;
      const tackBefore = i ? tackOf(path[i].seg.twa) : tack0;
      if (i === 0 && firstTack && tackOf(r.first.twa) !== firstTack) continue;
      const turns = tackBefore && tackOf(r.first.twa) !== tackBefore ? turnCost(ctx, r.first.twa) * 1000 : 0;
      if (r.t + turns <= path[j].t + 1500) {
        path.splice(i + 1, j - i, { p: path[j].p, t: Math.min(r.t + turns, path[j].t), seg: r.first });
        replaced = true;
      }
    }
    i++;
  }
  return path;
}

function describe(ctx, path, t0) {
  const points = path.map(n => {
    const [lat, lon] = ctx.F.toLL(n.p[0], n.p[1]);
    return { lat, lon, t: n.t, ...(n.seg || {}) };
  });
  const maneuvers = [];
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const change = Math.abs(angDiff(b.heading, a.heading));
    const tacked = tackOf(a.twa) !== tackOf(b.twa);
    if (!tacked && change < 8) continue;
    maneuvers.push({
      lat: a.lat, lon: a.lon, t: a.t, index: i,
      type: tacked ? (Math.abs(b.twa) < 90 ? 'SLÅ' : 'JIBB') : (Math.abs(b.twa) > Math.abs(a.twa) ? 'FALL AV' : 'LUFF'),
      heading: Math.round(norm(b.heading)), cog: Math.round(b.cog), tack: tackOf(b.twa),
    });
  }
  let meters = 0;
  for (let i = 1; i < points.length; i++) meters += distance([points[i - 1].lat, points[i - 1].lon], [points[i].lat, points[i].lon]);
  const first = points[1];
  return {
    ok: true, points, maneuvers, meters, seconds: (points[points.length - 1].t - t0) / 1000,
    heading: first ? Math.round(first.heading) % 360 : null,
    cog: first ? Math.round(first.cog) % 360 : null,
    twa: first ? first.twa : null,
    tack: first ? tackOf(first.twa) : 0,
  };
}

/**
 * Raskeste rute fra `from` til `to` ([lat, lon]).
 * opts: { t0, field, land, polar, tack (nåværende halser), firstTack (tving første bord) }
 */
export function route(from, to, opts) {
  const ctx = context(from, opts.field, opts);
  const t0 = opts.t0 ?? Date.now();
  const a = ctx.F.toXY(from[0], from[1]), b = ctx.F.toXY(to[0], to[1]);
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 3) return { ok: false, reason: 'Du er ved merket' };
  const run = fine => search(ctx, a, b, t0, opts.tack || 0, opts.firstTack || 0, fine);
  const margin = ctx.o.margin;
  let path = run(false), hard = false, reducedMargin = false, shallow = false;
  // Slakk aldri på dybden før et tett søk har fått prøve
  if (!path && !ctx.o.quick) { hard = true; path = run(true); } // quick: bare første søk (sidevalg i briefingen)
  if (!path && !ctx.o.quick && margin > 0) { ctx.o.margin = 0; path = run(true); reducedMargin = !!path; }
  if (!path && !ctx.o.quick && !ctx.o.shallowOk) { ctx.o.shallowOk = true; path = run(false); shallow = !!path; }
  if (!path) return { ok: false, reason: 'Fant ingen seilbar rute (land i veien eller for lite vind)' };
  return { ...describe(ctx, path, t0), reducedMargin, shallow, hard };
}

/** Regn ut tiden på en tidligere plan på nytt med ferskt vær, fra ny posisjon. */
export function evaluate(from, waypoints, opts) {
  const ctx = context(from, opts.field, opts);
  const t0 = opts.t0 ?? Date.now();
  let p = ctx.F.toXY(from[0], from[1]), t = t0, tack = opts.tack || 0;
  const path = [{ p, t, seg: null }];
  const near = [from, waypoints[waypoints.length - 1]];
  for (const w of waypoints) {
    const q = ctx.F.toXY(w[0], w[1]);
    const r = fetchTo(ctx, p, q, t, near, 20);
    if (!r) return null;
    if (!r.first) continue;
    const next = tackOf(r.first.twa);
    t = r.t + (tack && next !== tack ? turnCost(ctx, r.first.twa) * 1000 : 0);
    tack = next; p = q;
    path.push({ p, t, seg: r.first });
  }
  return path.length > 1 ? describe(ctx, path, t0) : null;
}

/**
 * Anbefalt plan mot aktivt merke, med stabilitet (bytter bare plan når den nye
 * er merkbart raskere) og sammenligning av hva hvert bord koster.
 */
export function plan(from, to, opts, previous = null) {
  const fresh = route(from, to, opts);
  if (!fresh.ok) return fresh;
  let chosen = fresh;
  if (previous?.points?.length > 1) {
    const rest = previous.points.slice(1).filter(p => distance(from, [p.lat, p.lon]) > 25).map(p => [p.lat, p.lon]);
    // Hopp over punkter vi allerede har passert
    while (rest.length > 1 && distance(from, rest[1]) < distance(rest[0], rest[1])) rest.shift();
    const old = rest.length ? evaluate(from, rest, opts) : null;
    if (old && old.seconds <= fresh.seconds + Math.max(12, fresh.seconds * 0.015)) chosen = { ...old, kept: true };
  }
  if (opts.compareTacks && !fresh.hard) {
    const port = route(from, to, { ...opts, firstTack: -1 });
    const starboard = route(from, to, { ...opts, firstTack: 1 });
    chosen.tacks = { port: port.ok ? port.seconds : null, starboard: starboard.ok ? starboard.seconds : null };
  }
  return chosen;
}
