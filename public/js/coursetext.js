// Finner merker og baner i fritekst (seilingsbestemmelser, nettsider, innlimt liste).
// Bare koordinater som faktisk står i teksten brukes; ingenting gjettes.
const MIN = String.raw`(\d{1,2}(?:[.,]\d+)?)\s*['′’]?`;
const SEC = String.raw`(?:\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:["″”]|''|’’))?`;
const PAIR = new RegExp(
  // grader og minutter (evt. sekunder): N 59° 51,234' Ø 010° 39,876'
  String.raw`(?:\b([NS])\s*)?(?<![\d.,])(\d{1,2})(?:\s*[°º]\s*|\s+)${MIN}${SEC}(?:\s*([NS])(?![a-zæøå]))?`
  + String.raw`[\s,;/|–-]*(?:(?<![a-zæøå])([EØWV])\s*)?(?<!\d)(\d{1,3})(?:\s*[°º]\s*|\s+)${MIN}${SEC}(?:\s*([EØWV])(?![a-zæøå]))?`
  // desimalgrader: 59.85412, 10.66433
  + String.raw`|(?:\bN\s*)?(?<![\d.,])(-?\d{1,2}[.,]\d{3,})\s*°?\s*N?[\s,;/|]+(?:[EØ]\s*)?(-?\d{1,3}[.,]\d{3,})(?!\d)\s*°?(?:\s*[EØ](?![a-zæøå]))?`, 'gi');

const num = v => Number(String(v || 0).replace(',', '.'));

function position(m) {
  if (m[11] !== undefined) return { lat: num(m[11]), lon: num(m[12]) };
  const [, pre, d, mi, s, post, preLon, dLon, miLon, sLon, postLon] = m;
  // uten himmelretning eller gradtegn er det bare tall, ikke en posisjon
  if (!(pre || post) && !/[°º]/.test(m[0])) return null;
  if (num(mi) >= 60 || num(miLon) >= 60) return null;
  return {
    lat: (num(d) + num(mi) / 60 + num(s) / 3600) * (/s/i.test(pre || post || '') ? -1 : 1),
    lon: (num(dLon) + num(miLon) / 60 + num(sLon) / 3600) * (/[WV]/i.test(preLon || postLon || '') ? -1 : 1),
  };
}

const PORT = /(?<![a-zæøå])(babord|bb|port)(?![a-zæøå])/i;
const STARBOARD = /(?<![a-zæøå])(styrbord|sb|stb|starboard)(?![a-zæøå])/i;
const sideOf = text => (STARBOARD.test(text) === PORT.test(text) ? undefined : STARBOARD.test(text) ? 'starboard' : 'port');
const clean = text => String(text)
  .replace(new RegExp(PORT, 'gi'), '').replace(new RegExp(STARBOARD, 'gi'), '')
  .replace(/(?<![a-zæøå])(posisjon|pos|position|til|to)(?![a-zæøå])\.?/gi, '')
  .replace(/\(\s*\)/g, '').replace(/^[\s\-–—:;,.|*•()]+|[\s\-–—:;,|(]+$/g, '').replace(/\s+/g, ' ');
/** "Merke 3", "3.", "bøye 3" og "3" er samme merke */
const key = name => clean(name).toLowerCase().replace(/^(merke|bøye|boye|mark|buoy)\s*(nr\.?\s*)?/, '').replace(/\.$/, '');

function findMarks(lines) {
  const marks = [];
  let heading = '';
  for (const line of lines) {
    const found = [...line.matchAll(PAIR)].map(m => ({ m, p: position(m) }))
      .filter(x => x.p && Math.abs(x.p.lat) <= 90 && Math.abs(x.p.lon) <= 180);
    if (!found.length) { heading = line.length <= 40 ? line : ''; continue; }
    let from = 0;
    for (const { m, p } of found) {
      const before = line.slice(from, m.index);
      from = m.index + m[0].length;
      const rest = found.length === 1 ? `${before} ${line.slice(from)}` : before;
      let name = clean(before) || (found.length === 1 ? clean(line.slice(from)) : '') || clean(heading);
      if (name.length > 40) name = name.slice(0, 40).trim();
      marks.push({ ...p, name: name || `Punkt ${marks.length + 1}`, side: sideOf(rest) });
    }
    heading = '';
  }
  return marks;
}

/** Linjer som "Bane 2: Start - 1 (bb) - 4 (sb) - Mål" satt sammen av merkene over. */
function findCourses(lines, marks) {
  const byKey = new Map();
  for (const m of marks) {
    for (const k of [key(m.name), key(m.name.split(/\s*[-–:(]\s*|\s{2,}/)[0])]) if (k && !byKey.has(k)) byKey.set(k, m);
  }
  const lookup = k => byKey.get(k) || (/^(start|mål|finish)/.test(k) ? marks.find(m => m.name.toLowerCase().includes(k === 'finish' ? 'mål' : k)) : undefined);
  const courses = [];
  for (const line of lines) {
    const head = line.match(/^\s*((?:bane|løype|course)\s*[\wæøå]{0,6})\s*[:.]\s*(.+)$/i);
    if (!head || head[2].search(PAIR) >= 0) continue;
    const tokens = head[2].split(/\s*(?:->|=>|[-–—→>,])\s*/).filter(t => clean(t));
    if (tokens.length < 2) continue;
    const missing = [];
    const points = tokens.map(t => {
      const mark = lookup(key(t));
      if (!mark) { missing.push(clean(t)); return null; }
      return { ...mark, side: sideOf(t) || mark.side };
    });
    courses.push({ name: head[1].trim(), points: points.filter(Boolean), missing });
  }
  return courses;
}

/** Instruks til en AI-chat brukeren allerede har. Plassholderne har ingen tall, så den tolkes ikke selv som en bane. */
export const AI_PROMPT = `Les banekartet i det vedlagte bildet. Svar KUN med linjer i dette formatet, uten annen tekst:
Start <breddegrad>, <lengdegrad>
Merke 1 <breddegrad>, <lengdegrad> babord
Mål <breddegrad>, <lengdegrad>
Bane 1: Start - 1 (sb) - Mål

Regler:
- Desimalgrader med fem desimaler, punktum som desimaltegn.
- Bruk koordinatene som står i bildet. Står de ikke der, anslå dem ut fra kartet og skriv (anslått) bakerst på linjen.
- Skriv babord eller styrbord bare når bildet sier det.
- Én Bane-linje for hver bane, med merkene i rundingsrekkefølge.
- Ikke finn på merker eller baner.`;

export const warningFor = text => (/anslått/i.test(text) ? 'Noen posisjoner er anslått fra et kartbilde og kan være mange hundre meter feil. Sjekk dem mot kartet og dra merkene på plass.' : '');

export function readCourse(text) {
  const lines = String(text || '').split(/[\n\r]+/).map(l => l.replace(/\*\*|`|\(anslått\)/gi, '').trim()).filter(Boolean);
  const marks = findMarks(lines);
  return { marks, courses: findCourses(lines, marks) };
}
