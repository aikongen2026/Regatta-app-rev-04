// Seilaslogg hvert sekund, og prosent av polar per bein og hals.
// Punkt: {t, lat, lon, sog (m/s), cog, twd, tws (kn), ce, cn (strøm m/s øst/nord), leg, mark, polar, heel, pre}
import { angDiff, norm, vec, dirOf, KN } from './geo.js';
import { polarAt } from './polar.js';

const SETTLE = 30000, MIN_POINTS = 30;
const cos = d => Math.cos(d * Math.PI / 180);
const sum = v => v.reduce((a, b) => a + b, 0);
const mean = v => sum(v) / v.length;
const meanAngle = v => norm(dirOf(sum(v.map(a => vec(a, 1)[0])), sum(v.map(a => vec(a, 1)[1]))));

// Fart og kurs gjennom vannet, og vinden slik båten opplever den i vannmassen. twa > 0 = styrbord halser.
export function derive(p) {
  const g = vec(p.cog, p.sog), w = [g[0] - p.ce, g[1] - p.cn];
  const stw = Math.hypot(w[0], w[1]) / KN;
  const hdg = stw > 0.05 ? dirOf(w[0], w[1]) : p.cog;
  if (p.twd == null) return { stw, hdg };
  const air = vec(p.twd + 180, p.tws * KN), rel = [air[0] - p.ce, air[1] - p.cn];
  const twd = norm(dirOf(rel[0], rel[1]) + 180);
  return { stw, hdg, twd, tws: Math.hypot(rel[0], rel[1]) / KN, twa: angDiff(twd, hdg) };
}

const sailType = twa => twa < 70 ? 'kryss' : twa <= 135 ? 'slør' : 'lens';

// Seilpunktene som kan vurderes: ikke før start, ikke i ro, ikke under og rett etter manøvrer
function usable(points) {
  const out = [], recent = [];
  let blocked = points.length ? points[0].t + SETTLE : 0;
  for (const p of points) {
    const d = derive(p);
    while (recent.length && p.t - recent[0].t > 10000) recent.shift();
    if (d.stw > 0.5 && recent.some(r => Math.abs(angDiff(d.hdg, r.hdg)) > 45)) blocked = p.t + SETTLE;
    recent.push({ t: p.t, hdg: d.hdg });
    if (p.pre || p.twd == null || d.stw < 0.5 || p.t < blocked) continue;
    out.push({ ...d, t: p.t, leg: p.leg, mark: p.mark, polar: p.polar, heel: p.heel });
  }
  return out;
}

function score(rows, type) {
  if (rows.length < MIN_POINTS) return null;
  let speed = 0, target = 0, made = 0, best = 0;
  for (const r of rows) {
    const polar = polarAt(r.polar || 'orc', r.tws);
    speed += r.stw; target += polar.target(r.twa);
    if (!r.tacked) continue; // VMG sier bare noe når beinet måtte krysses eller jibbes
    made += r.stw * Math.abs(cos(r.twa));
    best += type === 'lens' ? polar.runSpeed * Math.abs(cos(polar.gybe)) : polar.beatSpeed * cos(polar.beat);
  }
  return { pct: speed / target * 100, vmg: type === 'slør' || !best ? null : made / best * 100 };
}

// Ett bein. Med begge halser på kryss eller lens finnes vindretningen ut fra egne kurser
// (midt mellom dem), så en feil i varslet retning ikke slår inn i tallene.
function legStats(rows) {
  const sides = list => [list.filter(r => r.twa < 0), list.filter(r => r.twa >= 0)];
  const type = sailType(mean(sides(rows).filter(s => s.length).map(s => mean(s.map(r => Math.abs(r.twa))))));
  let shift = 0, own = false;
  const [port, stb] = sides(rows);
  if (type !== 'slør' && port.length >= MIN_POINTS && stb.length >= MIN_POINTS) {
    const a = meanAngle(port.map(r => r.hdg)), b = meanAngle(stb.map(r => r.hdg));
    const half = Math.abs(angDiff(a, b)) / 2;
    const from = norm(meanAngle([a, b]) + (type === 'lens' ? 180 : 0));
    const diff = angDiff(from, meanAngle(rows.map(r => r.twd)));
    if (Math.abs(diff) <= 40 && half >= (type === 'lens' ? 5 : 25) && half <= 60) { shift = diff; own = true; }
  }
  const list = rows.map(r => ({ ...r, twa: angDiff(r.twd + shift, r.hdg) })).filter(r => Math.abs(r.twa) >= 25);
  const tacked = list.filter(r => r.twa < 0).length >= MIN_POINTS && list.filter(r => r.twa >= 0).length >= MIN_POINTS;
  return { type, own, shift, rows: list.map(r => ({ ...r, tacked })) };
}

function summary(rows, type) {
  const heels = rows.map(r => r.heel).filter(h => h != null);
  let seconds = 0;
  rows.forEach((r, i) => { seconds += i ? Math.min(10, (r.t - rows[i - 1].t) / 1000) : 1; });
  return {
    type, minutes: seconds / 60,
    tws: rows.length ? mean(rows.map(r => r.tws)) : null,
    heel: heels.length ? mean(heels) : null,
    port: score(rows.filter(r => r.twa < 0), type),
    stb: score(rows.filter(r => r.twa >= 0), type),
    all: score(rows, type),
  };
}

export function analyse(points) {
  const groups = new Map();
  for (const r of usable(points)) {
    const key = r.leg >= 0 ? r.leg : sailType(Math.abs(r.twa)); // uten bane: grupper etter seilas-type
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const legs = [], byType = { kryss: [], slør: [], lens: [] };
  for (const [key, rows] of [...groups].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'nb', { numeric: true }))) {
    const leg = legStats(rows);
    if (leg.rows.length < MIN_POINTS) continue;
    byType[leg.type].push(...leg.rows);
    legs.push({ name: typeof key === 'number' ? `Til ${leg.rows[0].mark}` : 'Uten bane', own: leg.own, shift: leg.shift, ...summary(leg.rows, leg.type) });
  }
  const totals = Object.entries(byType).filter(([, rows]) => rows.length).map(([type, rows]) => summary(rows, type));
  return { legs, totals };
}

// Tapet ved hvert slag og hver jibb, i sekunder: hvor langt båten kom fra 10 s før til 30 s etter
// halsskiftet, mot det den ville kommet med farten den hadde før og etter. Aksen er midt mellom
// kursene på de to halsene, så en feil i varslet vindretning slår ikke inn.
export function manoeuvres(points) {
  const rows = [];
  for (const p of points) {
    if (p.pre || p.twd == null) continue;
    const d = derive(p);
    rows.push({ t: p.t, leg: p.leg, hdg: d.hdg, stw: d.stw, twd: d.twd, side: d.twa >= 0 ? 1 : -1 });
  }
  const out = [];
  let last = -Infinity;
  for (let i = 1; i < rows.length; i++) {
    const t = rows[i].t;
    if (rows[i].side === rows[i - 1].side || t - last < 30000) continue;
    const span = (from, to) => rows.filter(r => r.t >= t + from && r.t <= t + to);
    const before = span(-45000, -10000), after = span(30000, 65000);
    const steadyRun = list => {
      if (list.length < 5 || list[list.length - 1].t - list[0].t < 25000) return null;
      const hdg = meanAngle(list.map(r => r.hdg));
      return list.every(r => r.leg === rows[i].leg && r.stw > 1 && Math.abs(angDiff(r.hdg, hdg)) < 20) ? hdg : null;
    };
    const a = steadyRun(before), b = steadyRun(after);
    if (a == null || b == null) continue;
    const between = Math.abs(angDiff(a, b));
    if (between < 25 || between > 140) continue;
    const axis = meanAngle([a, b]), off = Math.abs(angDiff(axis, meanAngle(before.map(r => r.twd))));
    const type = off < 35 ? 'slag' : off > 145 ? 'jibb' : null;
    if (!type) continue; // rundinger og kursendringer teller ikke
    const vmg = r => r.stw * cos(angDiff(r.hdg, axis));
    const ref = (mean(before.map(vmg)) + mean(after.map(vmg))) / 2;
    const mid = span(-10000, 30000);
    let made = 0, time = 0, hole = false;
    for (let k = 1; k < mid.length; k++) {
      const dt = (mid[k].t - mid[k - 1].t) / 1000;
      made += (vmg(mid[k]) + vmg(mid[k - 1])) / 2 * dt;
      time += dt;
      if (dt > 10) hole = true;
    }
    if (hole || time < 30 || ref < 0.5) continue; // hull i loggen
    out.push({ t, type, loss: time - made / ref });
    last = t;
  }
  return out;
}

export function lossSummary(list) {
  const of = type => {
    const v = list.filter(m => m.type === type).map(m => m.loss).sort((a, b) => a - b);
    if (!v.length) return null;
    const median = (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
    return { n: v.length, seconds: Math.round(Math.min(60, Math.max(0, median))) };
  };
  return { slag: of('slag'), jibb: of('jibb') };
}

export function logCsv(points) {
  const n = (v, d = 2) => v == null || !Number.isFinite(v) ? '' : v.toFixed(d).replace('.', ',');
  const head = ['tid', 'lat', 'lon', 'bein', 'merke', 'sog_kn', 'cog', 'vind_fra', 'vind_kn', 'strom_kn', 'strom_mot', 'fart_vann_kn', 'twa', 'malfart_kn', 'prosent', 'krengning', 'for_start', 'polar'];
  const rows = points.map(p => {
    const d = derive(p), target = d.twa == null ? null : polarAt(p.polar || 'orc', d.tws).target(d.twa);
    return [new Date(p.t).toISOString(), n(p.lat, 6), n(p.lon, 6), p.leg >= 0 ? p.leg : '', p.mark || '', n(p.sog / KN), n(p.cog, 0), n(p.twd, 0), n(p.tws, 1),
      n(Math.hypot(p.ce, p.cn) / KN), n(dirOf(p.ce, p.cn), 0), n(d.stw), n(d.twa, 0), n(target), target > 0.5 ? n(d.stw / target * 100, 0) : '', n(p.heel, 1), p.pre ? 1 : '', p.polar || ''];
  });
  return [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
}

// ---------------------------------------------------------------- lagring (IndexedDB tåler mange timer)
let db;
function open() {
  db ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('regatta-log', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('points', { autoIncrement: true }).createIndex('s', 's');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { db = null; reject(req.error); };
  });
  return db;
}
const run = async (mode, work) => {
  const tx = (await open()).transaction('points', mode), result = work(tx.objectStore('points'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(result?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
};
export const addPoint = point => run('readwrite', store => store.add(point));
export const loadSession = id => run('readonly', store => store.index('s').getAll(id));
export const removeSession = id => run('readwrite', store => {
  store.index('s').openCursor(IDBKeyRange.only(id)).onsuccess = e => { const c = e.target.result; if (c) { c.delete(); c.continue(); } };
});
// Seilas-id: 'g' (GPS) eller 'd' (simulator) + starttid. Nyeste først.
export async function sessions() {
  const ids = [];
  await run('readonly', store => {
    store.index('s').openKeyCursor(null, 'nextunique').onsuccess = e => { const c = e.target.result; if (c) { ids.push(c.key); c.continue(); } };
  });
  return ids.sort((a, b) => b.slice(1) - a.slice(1));
}
