// Import av koordinater/GPX/KML/GeoJSON og eksport til GPX.
const valid = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/** "59.2051, 10.7912", "59,2051 10,7912" eller "59 12.306 N 10 47.472 E" */
export function parsePair(text) {
  const s = String(text || '').trim();
  const dm = s.match(/^(\d{1,2})[°\s]+(\d{1,2}(?:[.,]\d+)?)['′]?\s*([NS])[\s,;]+(\d{1,3})[°\s]+(\d{1,2}(?:[.,]\d+)?)['′]?\s*([EØWV])$/i);
  const num = v => Number(v.replace(',', '.'));
  if (dm) {
    const lat = (Number(dm[1]) + num(dm[2]) / 60) * (dm[3].toUpperCase() === 'S' ? -1 : 1);
    const lon = (Number(dm[4]) + num(dm[5]) / 60) * (/[WV]/i.test(dm[6]) ? -1 : 1);
    return valid(lat, lon) ? [lat, lon] : null;
  }
  const m = s.match(/^(-?\d{1,2}(?:\.\d+)?)\s*°?\s*N?[\s,;]+(-?\d{1,3}(?:\.\d+)?)\s*°?\s*[EØ]?$/i)
    || s.match(/^(-?\d{1,2},\d+)\s*[\s;]\s*(-?\d{1,3},\d+)$/);
  if (!m) return null;
  const lat = num(m[1]), lon = num(m[2]);
  return valid(lat, lon) ? [lat, lon] : null;
}

export const parseList = text => String(text || '').split(/[\n\r]+/).map(parsePair).filter(Boolean);

/** Returnerer [{lat, lon, name}] */
export function parseFile(text) {
  const t = text.trim();
  if (t.startsWith('{')) {
    const out = [];
    const walk = g => {
      if (!g) return;
      if (g.type === 'FeatureCollection') g.features.forEach(walk);
      else if (g.type === 'Feature') {
        const before = out.length;
        walk(g.geometry);
        if (g.properties?.name && out.length === before + 1) out[before].name = g.properties.name;
      } else if (g.coordinates) {
        const flat = c => (typeof c[0] === 'number' ? out.push({ lat: c[1], lon: c[0] }) : c.forEach(flat));
        flat(g.coordinates);
      }
    };
    walk(JSON.parse(t));
    return out.filter(p => valid(p.lat, p.lon));
  }
  const doc = new DOMParser().parseFromString(t, 'application/xml');
  // Har filen flere ruter, gjelder den første (banen)
  const scope = tag => (tag === 'rtept' && doc.getElementsByTagName('rte')[0]) || doc;
  const gpx = tag => [...scope(tag).getElementsByTagName(tag)].map(e => ({
    lat: Number(e.getAttribute('lat')), lon: Number(e.getAttribute('lon')),
    name: e.getElementsByTagName('name')[0]?.textContent || undefined,
  }));
  // Rutepunkter og merker er baner; spor brukes bare som siste utvei
  for (const tag of ['rtept', 'wpt', 'trkpt']) {
    const pts = gpx(tag).filter(p => valid(p.lat, p.lon));
    if (pts.length) return pts;
  }
  return [...doc.getElementsByTagName('coordinates')]
    .flatMap(e => e.textContent.trim().split(/\s+/))
    .map(c => { const [lon, lat] = c.split(',').map(Number); return { lat, lon }; })
    .filter(p => valid(p.lat, p.lon));
}

const esc = s => String(s ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

export function toGpx({ marks = [], route = [], track = [] }) {
  const pt = (tag, p, name, time) =>
    `<${tag} lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${time ? `<time>${new Date(time).toISOString()}</time>` : ''}${name ? `<name>${esc(name)}</name>` : ''}</${tag}>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Never 2 late Regatta" xmlns="http://www.topografix.com/GPX/1/1">\n${[
    ...marks.map(m => pt('wpt', m, m.name)),
    marks.length > 1 ? `<rte><name>Bane</name>${marks.map(m => pt('rtept', m, m.name)).join('')}</rte>` : '',
    route.length ? `<rte><name>Anbefalt rute</name>${route.map((p, i) => pt('rtept', p, `R${i}`)).join('')}</rte>` : '',
    track.length ? `<trk><name>Seilt spor</name><trkseg>${track.map(p => pt('trkpt', p, null, p.t)).join('')}</trkseg></trk>` : '',
  ].filter(Boolean).join('\n')}\n</gpx>\n`;
}
