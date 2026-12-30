import { distance, bearing, destination, angDiff, norm, frame, vec, KN, dirOf } from './geo.js';
import { makeShadow } from './shadow.js';
import { adjustField } from './shadow.js';
import { makeLand } from './land.js';
import { steady, evaluate, simulated, toCsv } from './sailtest.js';
import { modelGap, windText, secondModelUrl, addSecond, nextLeg } from './briefing.js';
import { analyse, logCsv, addPoint, loadSession, removeSession, sessions, manoeuvres, lossSummary } from './racelog.js';
import { polarAt, POLARS } from './polar.js';
import { makeField, overWater, correctedObs, dataGaps, LIGHTHOUSES } from './wind.js';
import { laylines, onLayline, makeShiftTracker, windTrend, windFromCloseHauled, startInfo, mustBeat, parseRivals } from './tactics.js';
import { observedShift } from './shadow.js';
import { trackRounding, extraTurn } from './rounding.js';
import { parsePair, parseFile, toGpx } from './io.js';
import { readCourse, warningFor, AI_PROMPT } from './coursetext.js';
import { setupCourseImage } from './courseimage.js';
import { autoLayout, momentOf, trimPenalty, beamAt, LIMITS } from './crew.js';
import { crewPolar, powerOf, BOAT } from './crewpolar.js';

const VERSION = '36.22.0';
const $ = id => document.getElementById(id);
const STORE = 'regatta36';
const load = key => { try { return JSON.parse(localStorage.getItem(`${STORE}.${key}`)); } catch { return null; } };
const save = (key, value) => { try { localStorage.setItem(`${STORE}.${key}`, JSON.stringify(value)); } catch { /* fullt lager */ } };

const settings = { polar: 'orc', performance: 100, tackPenalty: 12, gybePenalty: 8, margin: 30, radius: 40, windSource: 'fetched', shadow: true, autoShift: true, mapType: 'fishing', voice: true, follow: true, showNext: true, crew: 0, crewKg: 85, cockpit: 1, crewPos: null, crewRoute: false, crewOpen: false, crewMini: false, ownFactor: 0.9831, raceMinutes: 60, rivals: '', ...load('settings') };
const state = {
  marks: [], active: 0, line: { pin: null, boat: null },
  ...load('course'),
};
let obs = load('obs');
let weather = load('weather'); // {t, points}
let track = load('track') || [];
let pos = null; // {lat, lon, sog (m/s), cog, t, acc, source}
let plans = [], planBusy = false, planDirty = true, lastPlanAt = 0, planId = 0;
let timerEnd = null, gpsWatch = null, demoTimer = null, wakeLock = null;
let passState = {}, spoken = {}, recent = [], windLog = [];
const shifts = makeShiftTracker();

const saveCourse = () => save('course', { marks: state.marks, active: state.active, line: state.line });
const ll = p => [p.lat, p.lon];
const activeMark = () => state.marks[state.active];
/** Data for runding av merke i. Start og mål rundes ikke. */
function roundingFor(i) {
  const m = state.marks;
  return i > 0 && i < m.length - 1 ? { prev: ll(m[i - 1]), next: ll(m[i + 1]), side: m[i].side || 'port' } : null;
}
let windShift = null; // vindskift målt fra egen kurs (kun ekte GPS)
let live = null; // nå-vind hentet fra nettet
// Vinden som korrigerer varselet: hentet nå-vind, eller avlesning fra båtens måler
let stations = [], stationError = '';
// Nærmeste stasjon med både styrke og retning, maks 90 min gammel
const stationObs = () => {
  const s = stations.find(x => x.wd != null && Date.now() - x.t < 90 * 60000);
  return s ? { t: s.t, lat: s.lat, lon: s.lon, tws: s.ws / KN, twd: s.wd, name: s.name } : null;
};
const fixedObs = () => {
  const p = pos || activeMark() || state.marks[0];
  return p ? correctedObs(weather?.points, stations, p) : null;
};
const activeObs = () => settings.windSource === 'boat' ? obs : settings.windSource === 'station' ? stationObs() : settings.windSource === 'corrected' ? fixedObs() : live && Date.now() - live.t < 30 * 60000 ? live : null;
// Samme vindfelt på skjermen som i ruten: varsel/måling + vindskygge bak land + skift fra egen kurs
let screenShadow = null;
Promise.all([fetch('data/coast.json').then(r => r.json()), fetch('data/depth.json').then(r => r.json()).catch(() => null)])
  .then(([coast, depth]) => { screenShadow = makeShadow(makeLand(coast, depth)); }).catch(() => { /* uten kystlinje: ingen skygge */ });
const field = () => {
  const f = makeField(weather?.points, activeObs());
  return f && adjustField(f, { shadow: settings.shadow ? screenShadow : null, shift: settings.autoShift ? windShift : null });
};
// Simulatoren har sin egen klokke
const nowMs = () => pos?.source === 'demo' ? pos.t : Date.now();
const sampleHere = (t = nowMs()) => {
  const f = field(), p = pos || activeMark() || state.marks[0];
  return f && p ? f.sample(p.lat, p.lon, t) : null;
};
const deg = v => `${String(Math.round(norm(v)) % 360).padStart(3, '0')}°`;
const clock = s => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}t ${String(m).padStart(2, '0')}m` : `${m}:${sec}`;
};
const meters = m => (m >= 1852 ? `${(m / 1852).toFixed(1)} nm` : `${Math.round(m)} m`);

if (!['fishing', 'chart', 'satellite', 'standard'].includes(settings.mapType)) settings.mapType = 'fishing';

// ---------------------------------------------------------------- kart
const map = L.map('map', { zoomControl: true }).setView([59.2, 10.78], 13);
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
const seamark = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenSeaMap' });
// Dybdekartet fra Fiste-appen: Kartverkets topografiske kart + sjødybder
const depthBase = L.tileLayer('https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png', { maxZoom: 19, attribution: '© Kartverket' });
const depths = L.tileLayer.wms('https://wms.geonorge.no/skwms1/wms.dybdedata2', { layers: 'Dybdedata2', format: 'image/png', transparent: true, version: '1.3.0', tileSize: 512, opacity: 0.94, maxZoom: 18, attribution: '© Kartverket · Sjøkart Dybdedata' });
const MAPS = {
  fishing: [depthBase, depths],
  chart: [L.tileLayer('https://cache.kartverket.no/v1/wmts/1.0.0/sjokartraster/default/webmercator/{z}/{y}/{x}.png', { maxZoom: 18, attribution: '© Kartverket' })],
  satellite: [L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Tiles © Esri' }), seamark],
  standard: [osm],
};
let shownLayers = [];
function setMap(type) {
  shownLayers.forEach(l => map.removeLayer(l));
  shownLayers = MAPS[type] || MAPS.fishing;
  shownLayers.forEach(l => l.addTo(map));
}
const courseLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const windLayer = L.layerGroup().addTo(map);
const trackLine = L.polyline([], { color: '#38bdf8', weight: 2, opacity: 0.8 }).addTo(map);
const boatMarker = L.marker([59.2, 10.78], {
  icon: L.divIcon({ className: 'boat', html: '<i></i>', iconSize: [30, 30] }), draggable: true, zIndexOffset: 1000,
});
boatMarker.on('dragend', () => { const p = boatMarker.getLatLng(); placeBoat([p.lat, p.lng]); });

const label = (at, html, className, size) => L.marker(at, { icon: L.divIcon({ html, className, iconSize: size }), interactive: false });

function drawCourse() {
  courseLayer.clearLayers();
  state.marks.forEach((m, i) => {
    const marker = L.marker(ll(m), { draggable: true, icon: L.divIcon({ className: `mk${i === state.active ? ' on' : ''}`, html: String(i + 1), iconSize: [28, 28] }) })
      .bindTooltip(document.createTextNode(m.name)).addTo(courseLayer); // navn fra filer: aldri som HTML
    marker.on('dragend', () => { const p = marker.getLatLng(); m.lat = p.lat; m.lon = p.lng; courseChanged(); });
  });
  if (state.marks.length > 1) L.polyline(state.marks.map(ll), { color: '#fff', weight: 1.5, opacity: 0.5, dashArray: '2 6', interactive: false }).addTo(courseLayer);
  const { pin, boat } = state.line;
  if (pin && boat) L.polyline([pin, boat], { color: '#22c55e', weight: 5 }).addTo(courseLayer);
  for (const [p, name] of [[pin, 'Pinne'], [boat, 'Startbåt']]) {
    if (p) L.circleMarker(p, { radius: 7, color: '#22c55e', fillOpacity: 1 }).bindTooltip(name).addTo(courseLayer);
  }
  $('marks').innerHTML = '';
  state.marks.forEach((m, i) => {
    const li = document.createElement('li');
    li.className = i === state.active ? 'active' : '';
    const name = document.createElement('span');
    name.textContent = `${i + 1}. ${m.name}`;
    name.onclick = () => setActive(i);
    const sideButton = document.createElement('button');
    if (roundingFor(i)) {
      const sb = m.side === 'starboard';
      sideButton.textContent = sb ? 'Styrbord' : 'Babord';
      sideButton.className = sb ? 'starboard' : 'port';
      sideButton.title = 'Siden merket skal ligge på når du runder';
      sideButton.onclick = () => { m.side = sb ? 'port' : 'starboard'; courseChanged(); };
    } else sideButton.hidden = true;
    const button = (text, fn, disabled) => {
      const b = document.createElement('button');
      b.textContent = text; b.onclick = fn; b.disabled = !!disabled;
      return b;
    };
    li.append(name, sideButton,
      button('↑', () => { state.marks.splice(i - 1, 0, ...state.marks.splice(i, 1)); courseChanged(); }, i === 0),
      button('✕', () => { state.marks.splice(i, 1); if (state.active > i) state.active--; courseChanged(); }));
    const r = roundingFor(i);
    if (r && extraTurn(r.prev, ll(m), r.next, r.side)) {
      const warn = document.createElement('small');
      warn.className = 'warnText';
      warn.textContent = `Ekstra runde: banen svinger motsatt vei. Sjekk om ${m.name} skal rundes med ${r.side === 'port' ? 'styrbord' : 'babord'}.`;
      li.append(warn);
    }
    $('marks').append(li);
  });
}

// ---------------------------------------------------------------- mannskap
// Antall > 0: ORC-polaren justeres med fartsmodellen. Brukes av rute, laylines og måltall.
function crewCfg(manual = settings.crewRoute) {
  if (!(settings.crew > 0)) return null;
  const cfg = { n: Math.min(10, settings.crew), kg: settings.crewKg, cockpit: Number(settings.cockpit) };
  if (manual && settings.crewPos?.people.length === cfg.n) {
    cfg.moment = Math.round(momentOf(settings.crewPos.people, cfg.kg, cfg.cockpit));
    cfg.trim = settings.crewPos.trim;
  }
  return cfg;
}
function polarSpec() {
  const cfg = crewCfg();
  return cfg ? crewPolar(settings.polar, cfg) : settings.polar;
}

const pct = v => `${v >= 0.0005 ? '+' : ''}${(v * 100).toFixed(1).replace('.', ',')} %`;
let crewShown = '', crewDrag = null, crewView = null;
// Tegner båten sett ovenfra. mini = større prikker så de kan leses i miniatyr.
function crewSvg(people, starboard, cockpit, mini) {
  const sign = starboard ? 1 : -1, unit = 74 / BOAT.halfBeam, r = mini ? 17 : 11, placed = [];
  const dots = people.map((p, i) => {
    let y = 20 + p.y * 320;
    const x = 100 + p.s * sign * Math.max(0, beamAt(p.y) * unit - r) * (i <= cockpit ? 0.75 : 1);
    // i miniatyren flyttes figurer fra hverandre så numrene kan leses
    if (mini) { while (placed.some(q => Math.abs(q.x - x) < 2 * r && Math.abs(q.y - y) < 2 * r)) y -= 3; placed.push({ x, y }); }
    return `<g data-i="${i}" style="cursor:grab"><circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r}" fill="${i ? (i <= cockpit ? '#a3e635' : '#38bdf8') : '#f59e0b'}"/><text x="${x.toFixed(0)}" y="${(y + r * 0.36).toFixed(0)}" text-anchor="middle" font-size="${mini ? 18 : 11}" fill="#04121f">${i + 1}</text></g>`;
  }).join('');
  return `<path d="M100 8 C150 70 176 150 174 225 L160 348 L40 348 L26 225 C24 150 50 70 100 8Z" fill="#10263d" stroke="#94a3b8" stroke-width="${mini ? 5 : 2}"/>
    <circle cx="100" cy="150" r="4" fill="#e2e8f0"/>
    <text x="${starboard ? (mini ? 180 : 196) : (mini ? 20 : 4)}" y="${mini ? 40 : 30}" text-anchor="${starboard ? 'end' : 'start'}" font-size="${mini ? 34 : 12}" fill="#e2e8f0">${mini ? '' : 'Vind '}${starboard ? '↙' : '↘'}</text>${dots}`;
}

// Miniatyren viser alltid forholdene akkurat nå
let miniShown = '';
function drawMini() {
  if ($('crewMini').hidden) return;
  const s = sampleHere(), moving = pos?.cog != null && pos.sog > 0.5 && s;
  const fromWind = moving ? norm(s.twd - pos.cog) : 45;
  const twa = Math.round(fromWind > 180 ? 360 - fromWind : fromWind), tws = s?.tws ?? 10;
  const n = Math.min(10, settings.crew || 5), cockpit = Number(settings.cockpit);
  const people = settings.crewPos?.people.length === n ? settings.crewPos.people : autoLayout(n, cockpit, twa, tws, powerOf(tws, Math.max(30, twa))).people;
  const svg = crewSvg(people, fromWind <= 180, cockpit, true);
  if (svg !== miniShown) $('crewMiniBoat').innerHTML = miniShown = svg;
}

// Panel (PC: fast på høyre side) og miniatyr (ved siden av kartet). Etter slag vises miniatyren i 5 sekunder.
const wideScreen = matchMedia('(min-width:900px) and (min-height:521px)');
let panelOpen = wideScreen.matches && settings.crewOpen, miniPinned = !wideScreen.matches && settings.crewMini, flashTimer = null;
function showCrew() {
  $('crewPanel').hidden = !panelOpen;
  $('crewMini').hidden = panelOpen || !(miniPinned || flashTimer);
  $('crewMini').classList.toggle('flash', !!flashTimer);
  document.body.classList.toggle('crew-open', panelOpen);
  crewShown = ''; drawCrew();
  map.invalidateSize({ pan: false });
}
function setCrewView(open, pinned) {
  panelOpen = open; miniPinned = pinned;
  clearTimeout(flashTimer); flashTimer = null;
  if (wideScreen.matches) settings.crewOpen = open; else settings.crewMini = pinned;
  save('settings', settings);
  showCrew();
}
function flashCrew() {
  if (panelOpen) return;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashTimer = null; showCrew(); }, 5000);
  showCrew();
}

function drawCrew() {
  drawMini();
  if ($('crewPanel').hidden) return;
  const s = sampleHere(), view = $('crewView').value, wind = $('crewWind').value;
  const moving = pos?.cog != null && pos.sog > 0.5 && s;
  const fromWind = moving ? norm(s.twd - pos.cog) : 45; // 0-180: vinden fra styrbord
  const twa = view === 'now' ? Math.round(fromWind > 180 ? 360 - fromWind : fromWind) : Number(view);
  const tws = wind === 'now' ? Math.round((s?.tws ?? 10) * 2) / 2 : Number(wind) / KN;
  const starboard = $('crewTack').value === 'now' ? fromWind <= 180 : $('crewTack').value === 'starboard';
  const mode = settings.polar;
  const n = Math.min(10, settings.crew || 5), cockpit = Number(settings.cockpit), kg = settings.crewKg;
  const key = JSON.stringify([twa, tws, starboard, mode, n, cockpit, kg, settings.crew, settings.crewPos, settings.crewRoute]);
  if (key === crewShown && !crewDrag) return;
  crewShown = key;

  const a = Math.max(30, twa), up = a < 70, run = a > 135;
  // VMG-mål på kryss og lens, fart ellers
  const speed = cfg => {
    const p = polarAt(cfg ? crewPolar(mode, cfg) : mode, tws);
    return up ? { v: p.beatSpeed * Math.cos(p.beat * Math.PI / 180), angle: p.beat } : run ? { v: p.runSpeed * -Math.cos(p.gybe * Math.PI / 180), angle: p.gybe } : { v: p.target(a), angle: a };
  };
  const mine = speed({ n, kg, cockpit }), cert = speed(null);
  const auto = autoLayout(n, cockpit, twa, tws, powerOf(tws, a));
  const manual = settings.crewPos?.people.length === n ? settings.crewPos.people : null;
  const people = manual || auto.people;
  crewView = { people: people.map(p => ({ ...p })), auto: auto.people, starboard, kg };

  $('crewBoat').innerHTML = crewSvg(people, starboard, cockpit, false);
  $('crewRoles').textContent = people.map((p, i) => `${i + 1} ${p.role}`).join(' · ');
  $('crewText').textContent = `${moving || view !== 'now' ? '' : 'Eksempel (ingen GPS-fart). '}${manual ? 'Manuell plassering. ' : ''}${auto.text}`;

  const lines = [`${up ? 'Kryss-VMG' : run ? 'Lens-VMG' : 'Målfart'} ${mine.v.toFixed(2)} kn (${pct(mine.v / cert.v - 1)} mot sertifikatmannskapet)`];
  if (up || run) lines.push(`${up ? 'Kryssvinkel' : 'Jibbevinkel'} ${mine.angle.toFixed(1)}° (sertifikat ${cert.angle.toFixed(1)}°)`);
  if (manual) {
    const own = speed({ n, kg, cockpit, moment: momentOf(manual, kg, cockpit), trim: trimPenalty(manual, auto.people, kg) });
    const advised = speed({ n, kg, cockpit, moment: momentOf(auto.people, kg, cockpit) });
    lines.push(`Din plassering: ${pct(own.v / advised.v - 1)} mot anbefalt`);
  }
  lines.push(n * kg > 415 ? 'Over 415 kg er forlenget utover ORC-tallene.' : 'Regnet mellom ORC-tallene for 170 og 415 kg.');
  $('crewResult').replaceChildren(...lines.map(t => Object.assign(document.createElement('div'), { textContent: t })));

  const [min, max] = LIMITS[mode] || LIMITS.orc, total = Math.round(n * kg);
  const aft = Math.min(n, 1 + cockpit);
  $('crewNote').textContent = settings.crew > 0 ? `${n} personer = ${total} kg · ${aft} i cockpit, ${n - aft} fri vekt. Brukes i rute og laylines.` : 'Antall 0: farten justeres ikke. Skissen viser 5 personer.';
  $('crewLimit').textContent = !(settings.crew > 0) ? '' : total > max ? `Over sertifikatets maks ${max} kg med ${total - max} kg. I ORC-regatta må dere da ha nytt sertifikat.`
    : total < min ? `Under ${min} kg, minstevekten når regattaen krever den.` : '';

  const cfg = { n, kg, cockpit }, winds = [3, 5, 7, 10], mineP = crewPolar(mode, cfg);
  const change = (w, f) => pct(f(polarAt(mineP, w / KN)) / f(polarAt(mode, w / KN)) - 1);
  $('crewTable').innerHTML = `<tr><th>Vind m/s</th>${winds.map(w => `<th>${w}</th>`).join('')}</tr>`
    + [['Kryss', p => p.beatSpeed * Math.cos(p.beat * Math.PI / 180)], ['Slør', p => p.target(100)], ['Lens', p => p.runSpeed * -Math.cos(p.gybe * Math.PI / 180)]]
      .map(([name, f]) => `<tr><td>${name}</td>${winds.map(w => `<td>${change(w, f)}</td>`).join('')}</tr>`).join('');
}

function saveCrew() {
  save('settings', settings);
  plans = []; planDirty = true; crewShown = '';
  drawRoute(); render(); drawCrew();
}
// manuell plassering: dra figurene i skissen
const boatPoint = e => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform($('crewBoat').getScreenCTM().inverse()); return [p.x, p.y]; };
$('crewBoat').onpointerdown = e => {
  const g = e.target.closest('g[data-i]');
  if (!g) return;
  crewDrag = { i: Number(g.dataset.i), view: crewView };
  $('crewBoat').setPointerCapture(e.pointerId);
  e.preventDefault();
};
$('crewBoat').onpointermove = e => {
  if (!crewDrag) return;
  const { i, view } = crewDrag, [x, y] = boatPoint(e);
  const at = Math.min(0.95, Math.max(0.12, (y - 20) / 320));
  const width = Math.max(1, beamAt(at) * 74 / BOAT.halfBeam - 11) * (i <= Number(settings.cockpit) ? 0.75 : 1);
  view.people[i] = { ...view.people[i], y: at, s: Math.min(1, Math.max(-1, (x - 100) / width * (view.starboard ? 1 : -1))) };
  settings.crewPos = { people: view.people.map(p => ({ ...p })), trim: trimPenalty(view.people, view.auto, view.kg) };
  crewShown = ''; drawCrew();
};
$('crewBoat').onpointerup = $('crewBoat').onpointercancel = () => { if (crewDrag) { crewDrag = null; saveCrew(); } };
$('crewAuto').onclick = () => { settings.crewPos = null; saveCrew(); };

const crewControl = L.control({ position: 'topright' });
crewControl.onAdd = () => {
  const b = L.DomUtil.create('button', 'crewButton');
  b.type = 'button'; b.textContent = '👥'; b.title = 'Mannskap og plassering';
  L.DomEvent.disableClickPropagation(b);
  // PC: åpne/lukk sidepanelet. Telefon: vis/skjul miniatyren (panelet direkte til antallet er satt).
  b.onclick = () => {
    if (panelOpen) setCrewView(false, miniPinned);
    else if (wideScreen.matches || !(settings.crew > 0)) setCrewView(true, miniPinned);
    else setCrewView(false, !miniPinned);
  };
  return b;
};
crewControl.addTo(map);

// Stort kart: skjul tallfeltene og gjør varselfeltet lavt, så kartet får plassen
const sizeControl = L.control({ position: 'topright' });
sizeControl.onAdd = () => {
  const b = L.DomUtil.create('button', 'sizeButton');
  b.type = 'button';
  const show = () => {
    document.body.classList.toggle('bigmap', !!settings.bigMap);
    b.textContent = settings.bigMap ? '▼ Vis tall' : '▲ Stort kart';
  };
  L.DomEvent.disableClickPropagation(b);
  b.onclick = () => { settings.bigMap = !settings.bigMap; save('settings', settings); show(); map.invalidateSize({ pan: false }); };
  show();
  setTimeout(() => map.invalidateSize({ pan: false }));
  return b;
};
sizeControl.addTo(map);
for (const id of ['crewView', 'crewWind', 'crewTack']) $(id).onchange = drawCrew;
$('crewClose').onclick = () => setCrewView(false, miniPinned);
$('crewMiniOpen').onclick = () => setCrewView(true, miniPinned);
$('crewMiniClose').onclick = () => setCrewView(false, false);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && panelOpen && !document.querySelector('dialog[open]')) setCrewView(false, miniPinned); });
wideScreen.addEventListener('change', () => { panelOpen = wideScreen.matches && settings.crewOpen; miniPinned = !wideScreen.matches && settings.crewMini; showCrew(); });

function drawRoute() {
  routeLayer.clearLayers();
  const style = [{ color: '#ef4444', weight: 5, dashArray: '8 8' }, { color: '#f59e0b', weight: 3.5, dashArray: '8 8' }];
  plans.forEach((plan, i) => {
    if (!plan?.ok || (i && !settings.showNext)) return;
    L.polyline(plan.points.map(ll), { ...style[i], interactive: false }).addTo(routeLayer);
    for (const m of plan.maneuvers) label(ll(m), `${m.type} ${deg(m.heading)}`, `turn${i ? ' next' : ''}`, [78, 22]).addTo(routeLayer);
  });
  const mark = activeMark(), s = sampleHere();
  if (pos && mark && s) {
    const lines = laylines(ll(pos), ll(mark), s, polarSpec(), settings.performance / 100);
    if (lines) for (const end of [lines.port, lines.starboard]) L.polyline([ll(mark), end], { color: '#e2e8f0', weight: 1.5, opacity: 0.75, interactive: false }).addTo(routeLayer);
  }
}

function drawWind() {
  windLayer.clearLayers();
  const f = field();
  if (!f) return;
  const b = map.getBounds();
  for (const fy of [0.25, 0.7]) for (const fx of [0.2, 0.55, 0.85]) {
    const at = [b.getSouth() + (b.getNorth() - b.getSouth()) * fy, b.getWest() + (b.getEast() - b.getWest()) * fx];
    const s = f.sample(at[0], at[1], nowMs());
    const cur = Math.hypot(...s.cur);
    const curHtml = cur > 0.05 ? `<div style="color:#38bdf8;transform:rotate(${Math.atan2(s.cur[0], s.cur[1]) * 180 / Math.PI}deg)">⇡</div>` : '';
    label(at, `<div style="transform:rotate(${s.twd + 180}deg)">↑</div><small>${(s.tws * KN).toFixed(0)} m/s</small>${curHtml}`, 'windmark', [40, 56]).addTo(windLayer);
  }
}

// ---------------------------------------------------------------- bane
function courseChanged() {
  clearBrief();
  state.active = Math.min(state.active, Math.max(0, state.marks.length - 1));
  passState = {}; plans = []; planDirty = true;
  saveCourse(); drawCourse(); drawRoute();
  refreshWeather(); render();
}
function setActive(i) {
  state.active = Math.max(0, Math.min(i, state.marks.length - 1));
  spoken = {};
  courseChanged();
}
function addMark(point, type = 'runding', name) {
  const mark = { lat: point[0], lon: point[1], type, name: name || (type === 'start' ? 'Start' : type === 'mål' ? 'Mål' : `Bøye ${state.marks.filter(m => m.type === 'runding').length + 1}`) };
  const finish = state.marks.findIndex(m => m.type === 'mål');
  if (type === 'start') {
    state.marks = [mark, ...state.marks.filter(m => m.type !== 'start')];
    state.active = state.marks.length > 1 ? 1 : 0;
  } else if (type === 'mål') state.marks = [...state.marks.filter(m => m.type !== 'mål'), mark];
  else if (finish >= 0) state.marks.splice(finish, 0, mark);
  else state.marks.push(mark);
  courseChanged();
}
function setCourse(points) {
  state.marks = points.map((p, i) => ({
    lat: p.lat, lon: p.lon, ...(p.side && { side: p.side }),
    type: i === 0 ? 'start' : i === points.length - 1 ? 'mål' : 'runding',
    name: p.name || (i === 0 ? 'Start' : i === points.length - 1 ? 'Mål' : `Bøye ${i}`),
  }));
  state.active = state.marks.length > 1 ? 1 : 0;
  courseChanged();
  map.fitBounds(state.marks.map(ll), { padding: [30, 30] });
}

// ---------------------------------------------------------------- vær
let weatherBusy = false, weatherError = '';
function weatherPoints() {
  const course = [pos, ...state.marks.slice(state.active)].filter(Boolean);
  if (!course.length) { const c = map.getCenter(); course.push({ lat: c.lat, lon: c.lng }); }
  const pts = [];
  course.forEach((p, i) => {
    if (i && distance(ll(course[i - 1]), ll(p)) > 1500) pts.push([(course[i - 1].lat + p.lat) / 2, (course[i - 1].lon + p.lon) / 2]);
    pts.push(ll(p));
  });
  const near = pts.filter((p, i) => pts.findIndex(q => distance(p, q) < 500) === i).slice(0, 10);
  // Varsel også der fyrene står, så det kan sammenlignes med målingene
  const lights = stations.filter(s => LIGHTHOUSES.includes(s.id) && distance([s.lat, s.lon], near[0]) < 60000);
  return [...near, ...lights.map(s => [s.lat, s.lon]).filter(p => !near.some(q => distance(p, q) < 500))];
}
async function refreshWeather(force = false) {
  const pts = weatherPoints();
  const covered = weather?.points && pts.every(p => weather.points.some(w => distance(p, [w.lat, w.lon]) < 1500));
  if (weatherBusy || (!force && covered && Date.now() - weather.t < 10 * 60000)) return;
  weatherBusy = true;
  try {
    const res = await fetch(`api/forecast?points=${pts.map(p => p.map(v => v.toFixed(3)).join(',')).join(';')}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    const missing = data.points.filter(p => !p.alt?.length);
    if (missing.length) { // uten modell 2 virker alt annet som før
      try { addSecond(missing, await (await fetch(secondModelUrl(missing), { signal: AbortSignal.timeout(8000) })).json()); } catch { /* prøves igjen neste gang */ }
    }
    weather = { t: data.t, points: data.points };
    save('weather', weather);
    weatherError = '';
    planDirty = true;
  } catch {
    weatherError = 'Får ikke hentet nytt værvarsel';
  } finally {
    weatherBusy = false;
  }
  drawWind(); renderForecast(); render();
}

function renderForecast() {
  const p = weather?.points?.[0];
  if (!p) return;
  const second = new Map((p.alt || []).map(r => [r.t, `${r.ws.toFixed(1)} ${deg(r.wd)}`]));
  $('forecast').innerHTML = p.series.filter(r => r.t > Date.now() - 3600000).slice(0, 10).map(r =>
    `<tr><td>${new Date(r.t).toLocaleTimeString('no', { hour: '2-digit', minute: '2-digit' })}</td><td>${r.ws.toFixed(1)}</td><td>${r.gust != null ? r.gust.toFixed(0) : '–'}</td><td>${deg(r.wd)}</td><td>${r.cs != null ? `${(r.cs / KN).toFixed(1)} mot ${deg(r.cd)}` : '–'}</td><td>${r.wh != null ? r.wh.toFixed(1) : '–'}</td><td>${second.get(r.t) || '–'}</td></tr>`).join('');
  const gap = modelGap(weather.points, p.lat, p.lon, Date.now() + 3600000);
  const models = !gap ? '' : ` · om en time: modell 2 (DWD ICON) ${gap.disagree ? 'er UENIG' : 'er enig'} (${Math.round(Math.abs(gap.twd))}°, ${Math.abs(gap.tws * KN).toFixed(1)} m/s forskjell)`;
  $('forecastInfo').textContent = `${p.source}${models}${p.sea ? '' : ' · ingen strøm/bølgedata her'} · hentet ${new Date(weather.t).toLocaleTimeString('no', { hour: '2-digit', minute: '2-digit' })}`;
}

// ---------------------------------------------------------------- banebriefing
let briefWorker = null;
const clockOf = t => new Date(t).toLocaleTimeString('no', { hour: '2-digit', minute: '2-digit' });

function showBrief({ done, total, legs, second }) {
  $('briefStatus').textContent = done < total ? `Regner … ${done} av ${total}. Tallene blir sikrere underveis.` : `Ferdig. ${total} beregninger${second ? '' : ' (den andre værmodellen mangler)'}.`;
  const items = legs.map((l, i) => {
    const head = `<b>${i + 1}. Til ${esc(l.name)}</b>`;
    if (!l.ok) return `<li>${head}<br>${esc(l.reason)}</li>`;
    const spread = l.slowest - l.fastest > 60 ? ` (${Math.round(l.fastest / 60)}–${Math.round(l.slowest / 60)})` : '';
    const turns = [l.tacks && `Slag: ${l.tacks}`, l.gybes && `Jibber: ${l.gybes}`].filter(Boolean).join(' · ') || 'Ingen slag eller jibb';
    const board = l.longTack ? ` · Lengste bord: ${l.longTack}${l.flips ? ' (snur ved 10° dreining)' : ''}` : '';
    const gain = l.safe && l.gain ? `, ca. ${Math.round(l.gain)} s` : '';
    return `<li>${head} · ${l.type} · ${deg(l.course)} · ${(l.meters / 1852).toFixed(1).replace('.', ',')} nm<br>
      Vind ${windText(l.tws, l.twd)} · ca. ${Math.round(l.seconds / 60)} min${spread} · ved merket ${clockOf(l.eta)}<br>
      ${turns}${board}<br>Seil: ${esc(l.sail)}<br><b class="${l.safe ? 'safe' : ''}">Trygg side: ${esc(l.verdict)}${gain}</b></li>`;
  });
  $('briefResult').innerHTML = `<ul class="brief">${items.join('')}</ul>`;
}

function clearBrief() {
  briefWorker?.terminate(); briefWorker = null;
  $('briefResult').innerHTML = ''; $('briefStatus').textContent = '';
}

$('briefRun').onclick = async () => {
  if (state.marks.length < 2) return alert('Legg inn en bane først.');
  clearBrief();
  $('briefStatus').textContent = 'Henter vind …';
  await refreshWeather(true);
  if (!weather?.points?.length) { $('briefStatus').textContent = 'Får ikke hentet værvarsel.'; return; }
  const t0 = Date.parse($('briefTime').value) || timerEnd || Date.now();
  const last = weather.points[0].series.at(-1).t;
  if (t0 > last) { $('briefStatus').textContent = `Varselet rekker bare til ${new Date(last).toLocaleString('no', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. Velg en tidligere starttid.`; return; }
  const { pin, boat } = state.line;
  const start = pin && boat ? [(pin[0] + boat[0]) / 2, (pin[1] + boat[1]) / 2] : ll(state.marks[0]);
  const legs = state.marks.slice(1).map((m, i) => ({ name: m.name, mark: ll(m), round: roundingFor(i + 1) }));
  briefWorker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); // egen tråd, så ruten underveis ikke stopper
  briefWorker.onmessage = ({ data }) => {
    if (data.error) { $('briefStatus').textContent = `Kunne ikke lage briefing: ${data.error}`; return; }
    showBrief(data);
    if (data.done === data.total) { briefWorker.terminate(); briefWorker = null; }
  };
  $('briefStatus').textContent = 'Regner … dette kan ta et minutt.';
  briefWorker.postMessage({ briefing: {
    points: weather.points, obs: t0 - Date.now() < 30 * 60000 ? activeObs() : null, start, legs, t0,
    opts: { polar: polarSpec(), sails: settings.polar, performance: settings.performance / 100, tackPenalty: settings.tackPenalty, gybePenalty: settings.gybePenalty, margin: settings.margin, shadow: settings.shadow },
  } });
};

// ---------------------------------------------------------------- ruting
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let landInfo = null, sentFor = '', sentTack = 0, planTack = 0, lastTack = 0;
let shoal = { here: false, distance: null };
worker.onmessage = ({ data }) => {
  if (data.probe) {
    shoal = data.probe;
    if (shoal.distance != null) sayOnce('shoal', 'Grunt forut');
    return;
  }
  planBusy = false;
  if (data.id !== planId) return;
  if (sentFor !== courseKey()) { planDirty = true; return; }
  if (data.error) { plans = [{ ok: false, reason: data.error }]; }
  else {
    const before = plans[0]?.tack;
    plans = data.results;
    planTack = sentTack; // halsen båten lå på da planen ble regnet ut
    landInfo = data.land;
    if (before && plans[0]?.ok && plans[0].tack !== before) spoken = {};
  }
  drawRoute(); render();
};
worker.onerror = () => { planBusy = false; plans = [{ ok: false, reason: 'Ruteberegningen stoppet' }]; render(); };
// Alt brukeren kan endre som gjør et svar under beregning utdatert
const courseKey = () => JSON.stringify([state.active, state.marks.map(m => [m.lat, m.lon, m.side]),
  ['polar', 'performance', 'tackPenalty', 'gybePenalty', 'margin', 'shadow', 'autoShift', 'windSource', 'showNext', 'crew', 'crewKg', 'cockpit', 'crewRoute'].map(k => settings[k]),
  settings.windSource === 'boat' ? obs?.t : 0]);

function requestPlan() {
  const mark = activeMark();
  if (planBusy || !pos || !mark || !(weather?.points?.length || activeObs()?.tws)) return;
  if (!planDirty && Date.now() - lastPlanAt < 8000) return;
  planBusy = true; planDirty = false; lastPlanAt = Date.now(); sentFor = courseKey();
  const next = settings.showNext ? state.marks[state.active + 1] : null;
  sentTack = currentTack();
  worker.postMessage({
    id: ++planId, now: nowMs(), from: ll(pos), legs: [ll(mark), ...(next ? [ll(next)] : [])],
    rounds: [roundingFor(state.active) && { ...roundingFor(state.active), done: passState.done }, ...(next ? [roundingFor(state.active + 1)] : [])],
    points: weather?.points, obs: activeObs(),
    opts: { polar: polarSpec(), performance: settings.performance / 100, tackPenalty: settings.tackPenalty, gybePenalty: settings.gybePenalty, margin: settings.margin, tack: sentTack, shadow: settings.shadow, shift: settings.autoShift ? windShift : null },
    previous: plans[0]?.ok ? plans[0] : null,
  });
}

// ---------------------------------------------------------------- posisjon
function currentTack(s = sampleHere()) {
  if (!pos || !s || !(pos.sog > 0.4)) return 0;
  const twa = angDiff(pos.cog, s.twd);
  return Math.abs(twa) < 8 || Math.abs(twa) > 176 ? 0 : twa >= 0 ? -1 : 1;
}

// ---------------------------------------------------------------- seiltest
const test = { names: ['Genoa 23,81', 'Genoa 20,92'], runs: [], active: false, ...load('sailtest') };
const saveTest = () => save('sailtest', test);
const fix = (v, d = 1) => v == null ? '–' : v.toFixed(d).replace('.', ',');

function logSailTest(next, s, tack) {
  const run = test.active && test.runs[test.runs.length - 1];
  if (!run || !s || next.source === 'manual') return;
  const demo = next.source === 'demo';
  if (demo && run.demo === false) return; // ikke bland simulator inn i et ekte løp
  if (!demo && run.demo) run.samples = []; // ekte GPS tar over: kast simulatorpunktene
  run.demo = demo;
  const last = run.samples[run.samples.length - 1];
  if (last && next.t - last[0] < 900) return;
  run.samples.push([Math.round(next.t), +(next.sog / KN).toFixed(2), Math.round(next.cog), Math.round(norm(s.twd)), +s.tws.toFixed(1), tack]);
  if (run.samples.length % 10 === 0) saveTest();
  renderSailTest();
}

function renderSailTest() {
  const run = test.active && test.runs[test.runs.length - 1];
  $('testA').disabled = $('testB').disabled = !!run;
  $('testStop').disabled = !run;
  $('testA').textContent = `Start A: ${test.names[0]}`;
  $('testB').textContent = `Start B: ${test.names[1]}`;
  if (run) {
    const s = run.samples, minutes = s.length > 1 ? (s[s.length - 1][0] - s[0][0]) / 60000 : 0;
    const good = steady(s), count = side => good.filter(p => p[5] === side).length;
    $('testStatus').textContent = `${run.demo ? 'SIMULATOR. ' : ''}Logger ${test.names[run.sail]}: ${fix(minutes)} min. Gyldige punkter: styrbord ${count(1)}, babord ${count(-1)} (minst 30 på hver).`;
  } else {
    const sim = test.runs.filter(simulated).length;
    $('testStatus').textContent = `${test.runs.length} løp lagret${sim ? `, ${sim} fra simulator` : ''}.`;
  }
  if (run && run.samples.length % 5) return; // tabellen trenger ikke oppdateres hvert sekund
  const r = evaluate(test.runs), [a, b] = r.sails;
  const note = r.simulator ? 'SIMULATOR – ikke ekte målinger.' : r.excluded ? `${r.excluded} simulatorløp er holdt utenfor.` : '';
  const row = (label, get, d) => `<tr><th>${label}</th><td>${fix(get(a), d)}</td><td>${fix(get(b), d)}</td></tr>`;
  const head = `<tr><th></th><th>A</th><th>B</th></tr>`;
  $('testResult').innerHTML = !test.runs.length ? '' : `${note ? `<p class="warnText">${note}</p>` : ''}<table><thead>${head}</thead><tbody>
    ${row('Løp', x => x.runs, 0)}
    ${row('VMG styrbord', x => x.tacks[1]?.vmg, 2)}${row('VMG babord', x => x.tacks[-1]?.vmg, 2)}
    ${row('VMG snitt (kn)', x => x.vmg, 2)}${row('Fart (kn)', x => x.sog, 2)}
    ${row('Vind (kn)', x => x.tws)}${row('Slag til 90 % (s)', x => x.tackTime, 0)}
    </tbody></table>
    <p><b>${r.diff == null ? '' : `A er ${fix(Math.abs(r.diff))} % ${r.diff >= 0 ? 'bedre' : 'dårligere'} enn B på VMG. `}${r.verdict}</b></p>`;
}

function startSailTest(sail) {
  if (gpsWatch == null && !demoTimer) startGps();
  test.runs.push({ sail, note: '', samples: [] });
  test.active = true; $('testNote').value = '';
  keepAwake(); saveTest(); renderSailTest();
}
$('testA').onclick = () => startSailTest(0);
$('testB').onclick = () => startSailTest(1);
$('testStop').onclick = () => {
  const run = test.runs[test.runs.length - 1];
  test.active = false;
  if (run && !run.samples.length) test.runs.pop();
  saveTest(); renderSailTest();
};
$('testNote').oninput = () => { const run = test.runs[test.runs.length - 1]; if (run) { run.note = $('testNote').value; saveTest(); } };
['testNameA', 'testNameB'].forEach((id, i) => {
  $(id).value = test.names[i];
  $(id).onchange = () => { test.names[i] = $(id).value.trim() || `Seil ${'AB'[i]}`; saveTest(); renderSailTest(); };
});
$('testExport').onclick = () => test.runs.length && download(`seiltest-${new Date().toISOString().slice(0, 10)}.csv`, '\ufeff' + toCsv(test));
$('testUndo').onclick = () => { if (test.runs.length && confirm('Slette siste løp?')) { test.runs.pop(); test.active = false; saveTest(); renderSailTest(); } };
$('testClear').onclick = () => { if (confirm('Slette alle testløp?')) { test.runs = []; test.active = false; saveTest(); renderSailTest(); } };
$('testNote').value = test.runs[test.runs.length - 1]?.note || '';
renderSailTest();

// ---------------------------------------------------------------- seilaslogg (hvert sekund)
let logSession = load('logSession'), logFailed = false; // {id, last}
let gravity = null, gravityAt = 0, heel = null;

function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  const now = performance.now(), k = gravity ? Math.min(1, (now - gravityAt) / 1000) : 1; // ca. 1 s demping mot bølger
  const v = [a.x, a.y, a.z];
  gravity = gravity ? gravity.map((g, i) => g + k * (v[i] - g)) : v;
  gravityAt = now;
  const zero = settings.heelZero;
  if (!zero) return;
  const c = (gravity[0] * zero[0] + gravity[1] * zero[1] + gravity[2] * zero[2]) / (Math.hypot(...gravity) * Math.hypot(...zero));
  heel = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
}
async function startHeel() {
  if (!window.DeviceMotionEvent) return false;
  if (DeviceMotionEvent.requestPermission) { // iPhone/iPad spør om lov, og bare etter et trykk
    try { if (await DeviceMotionEvent.requestPermission() !== 'granted') return false; } catch { return false; }
  }
  addEventListener('devicemotion', onMotion);
  return true;
}

function logStatus() {
  const tilt = !settings.heelZero ? 'av' : heel == null ? 'venter på sensor' : `${Math.round(heel)}°`;
  $('logStatus').textContent = logFailed ? 'Kan ikke lagre loggen i denne nettleseren (privat modus eller fullt lager).'
    : `Logger hvert sekund når GPS eller simulator går. Krengning: ${tilt}.`;
}

function logPoint(next) {
  if (next.source !== 'gps' && next.source !== 'demo') return;
  const kind = next.source === 'demo' ? 'd' : 'g';
  if (!logSession || logSession.id[0] !== kind || next.t - logSession.last > 20 * 60000 || next.t < logSession.last - 60000) logSession = { id: kind + Math.round(next.t), last: 0 };
  if (next.t - logSession.last < 900) return;
  logSession.last = next.t;
  save('logSession', logSession);
  // Loggen bruker vinden uten skygge og skift, så prosent av polar ikke avhenger av de grove tilleggene
  const s = makeField(weather?.points, activeObs())?.sample(next.lat, next.lon, next.t), mark = activeMark();
  addPoint({
    s: logSession.id, t: Math.round(next.t), lat: next.lat, lon: next.lon, sog: next.sog, cog: next.cog,
    twd: s ? norm(s.twd) : null, tws: s ? s.tws : null, ce: s ? s.cur[0] : 0, cn: s ? s.cur[1] : 0,
    leg: state.marks.length > 1 && mark ? state.active : -1, mark: mark?.name || '', polar: settings.polar,
    heel: settings.heelZero && heel != null ? Math.round(heel * 10) / 10 : null, pre: !!(timerEnd && next.t < timerEnd),
  }).then(() => { logFailed = false; }, () => { logFailed = true; logStatus(); });
}

const sessionName = id => new Date(Number(id.slice(1))).toLocaleString('nb-NO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + (id[0] === 'd' ? ' (simulator)' : '');
const esc = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function selectedLog() {
  const id = $('logSession').value;
  return id ? loadSession(id) : [];
}

async function showLog() {
  logStatus();
  try {
    const ids = await sessions(), chosen = $('logSession').value;
    $('logSession').replaceChildren(...ids.map(id => new Option(sessionName(id), id)));
    if (ids.includes(chosen)) $('logSession').value = chosen;
    const points = await selectedLog(), r = analyse(points);
    const cell = (x, key) => x?.[key] == null ? '–' : `${Math.round(x[key])} %`;
    const row = (name, d, own) => `<tr><th>${esc(name)}${own ? ' *' : ''}<br><small>${d.type} · ${Math.round(d.minutes)} min · ${Math.round(d.tws)} kn${d.heel == null ? '' : ` · ${Math.round(d.heel)}°`}</small></th>`
      + `<td>${cell(d.port, 'pct')}</td><td>${cell(d.stb, 'pct')}</td><td><b>${cell(d.all, 'pct')}</b></td><td>${cell(d.all, 'vmg')}</td></tr>`;
    $('logResult').innerHTML = !points.length ? '<p class="muted">Ingen logg ennå.</p>'
      : !r.legs.length ? `<p class="muted">${points.length} punkter lagret. For lite jevn seiling til å regne prosent ennå.</p>`
      : `<table><thead><tr><th>Bein</th><th>Babord</th><th>Styrbord</th><th>Samlet</th><th>VMG</th></tr></thead><tbody>
        ${r.legs.map(l => row(l.name, l, l.own)).join('')}${r.totals.map(t => row(`Alt ${t.type}`, t)).join('')}
        </tbody></table>`;
    await showLoss();
  } catch { $('logResult').innerHTML = '<p class="muted">Fikk ikke lest loggen.</p>'; }
}

// Slagtap fra de siste GPS-seilasene. Velges en simulator-seilas, vises den alene og kan ikke tas i bruk.
async function showLoss() {
  const chosen = $('logSession').value, sim = chosen[0] === 'd';
  const ids = sim ? [chosen] : (await sessions()).filter(id => id[0] === 'g').slice(0, 10);
  const found = [];
  for (const id of ids) found.push(...manoeuvres(await loadSession(id)));
  const sum = lossSummary(found);
  const rows = [['slag', 'tackPenalty'], ['jibb', 'gybePenalty']].map(([type, key]) => {
    const m = sum[type];
    const use = m && !sim && m.n >= 5 && m.seconds !== settings[key] ? ` <button type="button" data-loss="${key}" data-value="${m.seconds}">Bruk ${m.seconds} sek</button>` : '';
    return `<p>Målt tap per ${type}: ${m ? `<b>${m.seconds} sek</b> (${m.n} stk)` : '–'} · i bruk ${settings[key]} sek${use}</p>`;
  }).join('');
  $('lossResult').innerHTML = rows + `<p class="muted">${sim ? 'Simulator: båten taper ingen fart i slag, så tallene sier ingenting om dere.' : 'Midtverdien fra de siste GPS-seilasene. Minst 5 må være målt før tallet kan tas i bruk.'}</p>`;
}
$('lossResult').onclick = e => {
  const key = e.target.dataset?.loss;
  if (!key) return;
  $(key).value = e.target.dataset.value;
  $(key).onchange();
  showLog();
};

$('logSession').onchange = $('logRefresh').onclick = () => showLog();
$('logExport').onclick = async () => {
  const points = await selectedLog();
  if (points.length) download(`logg-${new Date(points[0].t).toISOString().slice(0, 10)}.csv`, '\ufeff' + logCsv(points));
};
$('logDelete').onclick = async () => {
  const id = $('logSession').value;
  if (!id || !confirm(`Slette loggen for ${sessionName(id)}?`)) return;
  await removeSession(id);
  if (logSession?.id === id) logSession = null;
  showLog();
};
$('heelZero').onclick = async () => {
  if (!await startHeel()) return alert('Fikk ikke tilgang til krengningssensoren.');
  gravity = null;
  await new Promise(done => setTimeout(done, 1500));
  if (!gravity) return alert('Fant ingen krengningssensor på denne enheten.');
  settings.heelZero = [...gravity]; heel = 0;
  save('settings', settings); logStatus();
};
$('heelOff').onclick = () => {
  settings.heelZero = null; heel = null;
  removeEventListener('devicemotion', onMotion);
  save('settings', settings); logStatus();
};
if (settings.heelZero && window.DeviceMotionEvent) {
  addEventListener('devicemotion', onMotion); // får data med en gang der det ikke kreves nytt samtykke
  startHeel();
}
logStatus();

function onPosition(next) {
  const prev = pos;
  pos = next;
  recent.push(next);
  while (recent.length && next.t - recent[0].t > 20000) recent.shift();
  if (!prev) planDirty = true;
  boatMarker.setLatLng(ll(pos)).addTo(map);
  const icon = boatMarker.getElement()?.querySelector('i');
  if (icon) icon.style.transform = `rotate(${pos.cog}deg)`;
  if (settings.follow) map.panTo(ll(pos), { animate: false });
  if (pos.source !== 'manual' && (!track.length || next.t - track[track.length - 1].t > 5000)) {
    track.push({ lat: pos.lat, lon: pos.lon, t: next.t, ...(pos.source === 'demo' && { demo: true }) });
    if (track.length > 8000) track.shift();
    save('track', track);
    trackLine.setLatLngs(track.map(ll));
  }
  const s = sampleHere(), tack = currentTack(s);
  if (tack && tack !== lastTack) { // ny plan straks etter slag, og vis hvor mannskapet skal sitte
    if (lastTack && pos.source !== 'manual' && settings.crew > 0) flashCrew();
    lastTack = tack; planDirty = true; spoken = {};
  }
  logSailTest(next, s, tack);
  logPoint(next);
  if (s && tack && Math.abs(angDiff(pos.cog, s.twd)) < 65) state.shift = shifts.add(next.t, pos.cog, tack);
  else state.shift = null;
  if (pos.source !== 'manual' && pos.source !== 'demo') windShift = observedShift(next.t, state.shift, tack) ?? (windShift && next.t - windShift.t < 15 * 60000 ? windShift : null);
  // Vindlogg: på bidevind avslører styrt kurs hvor vinden kommer fra
  if (s && tack && pos.sog > 0.8 && pos.source !== 'manual' && pos.source !== 'demo' && Math.abs(angDiff(pos.cog, s.twd)) < 60) {
    windLog.push({ t: next.t, twd: windFromCloseHauled(pos.cog, tack, s.tws, polarSpec(), s.cur, pos.sog) });
    while (next.t - windLog[0].t > 20 * 60000) windLog.shift();
  }

  // Merkepassering (ikke startmerket, og ikke når båten er satt manuelt)
  const mark = activeMark();
  if (mark && pos.source !== 'manual' && state.active < state.marks.length - 1 && roundingFor(state.active)
      && trackRounding(passState, ll(pos), roundingFor(state.active).prev, ll(mark), roundingFor(state.active).next, roundingFor(state.active).side)) {
    say(`${mark.name} passert`);
    setActive(state.active + 1);
  }
  render();
}

function placeBoat(point) {
  stopGps(); stopDemo();
  pos = null; recent = []; plans = [];
  onPosition({ lat: point[0], lon: point[1], sog: 0, cog: 0, t: Date.now(), source: 'manual' });
  refreshWeather();
}

function stopGps() {
  if (gpsWatch != null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
  $('gps').textContent = 'Start GPS';
}
function startGps() {
  if (!navigator.geolocation) return alert('Denne nettleseren støtter ikke GPS.');
  stopDemo(); stopGps(); keepAwake();
  if (settings.heelZero) startHeel(); // iPhone krever et trykk for å gi sensortilgang på nytt
  pos = null; recent = []; windLog = []; shifts.reset();
  $('gps').textContent = 'Søker GPS…';
  gpsWatch = navigator.geolocation.watchPosition(({ coords, timestamp }) => {
    const here = [coords.latitude, coords.longitude];
    let sog = coords.speed, cog = coords.heading;
    // Regn ut fart/kurs selv når telefonen ikke oppgir dem
    const old = recent.find(r => r.source === 'gps' && timestamp - r.t > 2500 && timestamp - r.t < 9000);
    if (!(sog >= 0) || sog === null) sog = old ? distance(ll(old), here) / ((timestamp - old.t) / 1000) : 0;
    if (cog === null || !Number.isFinite(cog)) cog = old && distance(ll(old), here) > 4 ? bearing(ll(old), here) : pos?.cog ?? 0;
    $('gps').textContent = `Stopp GPS (±${Math.round(coords.accuracy)} m)`;
    onPosition({ lat: here[0], lon: here[1], sog, cog, t: timestamp, acc: coords.accuracy, source: 'gps' });
  }, err => {
    const text = err.code === 1 ? 'GPS er blokkert. Gi nettleseren tilgang til posisjon.' : 'Mistet GPS-signal';
    $('gps').textContent = text;
    if (err.code === 1) { stopGps(); alert(text); }
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
}

async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* ikke støttet */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (gpsWatch != null || demoTimer || timerEnd)) keepAwake();
});

// ---------------------------------------------------------------- simulator
function stopDemo() {
  clearInterval(demoTimer); demoTimer = null;
  $('demo').textContent = 'Start simulator';
}
function startDemo() {
  if (demoTimer) return stopDemo();
  if (state.marks.length < 2) return alert('Legg inn en bane først.');
  stopGps();
  logSession = null; // ny simulering = ny logg
  announced = '';
  const start = state.marks[0];
  pos = null; recent = []; plans = []; windLog = []; shifts.reset();
  track = track.filter(p => !p.demo); trackLine.setLatLngs(track.map(ll));
  setActive(1);
  onPosition({ lat: start.lat, lon: start.lon, sog: 0, cog: bearing(ll(start), ll(state.marks[1])), t: Date.now(), source: 'demo' });
  $('demo').textContent = 'Stopp simulator';
  let simTime = Date.now(), idx = 1, followed = null;
  demoTimer = setInterval(() => {
    if (!activeMark()) return stopDemo();
    // Båten seiler kun langs den anbefalte ruten (kontrollert mot land og grunner),
    // og venter mens ny rute regnes ut så den starter der båten faktisk er.
    if (planBusy || planDirty || !plans[0]?.ok) return requestPlan();
    if (followed !== plans[0]) { followed = plans[0]; idx = 1; }
    const pts = followed.points;
    let seconds = Number($('demoRate').value), at = ll(pos), cog = pos.cog, speed = pos.sog;
    while (seconds > 1e-3 && idx < pts.length) {
      const target = ll(pts[idx]), left = distance(at, target);
      if (left < 1) { idx++; continue; }
      cog = bearing(at, target);
      speed = Math.max(pts[idx].sog || 0, 1);
      const step = Math.min(speed * seconds, left);
      at = step < left ? destination(at, cog, step) : target;
      seconds -= step / speed;
      simTime += (step / speed) * 1000;
      if (step >= left && pts[idx].arc) { idx++; break; } // ta med hvert punkt i rundingen
    }
    onPosition({ lat: at[0], lon: at[1], sog: speed, cog, t: simTime, source: 'demo' });
    if (state.active === state.marks.length - 1 && distance(ll(pos), ll(activeMark())) < settings.radius) { stopDemo(); say('Mål'); }
  }, 1000);
}

// ---------------------------------------------------------------- varsler
function say(text) {
  navigator.vibrate?.([250, 120, 250]);
  if (!settings.voice || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'nb-NO'; u.rate = 1.05;
  speechSynthesis.speak(u);
}
function sayOnce(key, text) {
  if (spoken[key] && Date.now() - spoken[key] < 90000) return;
  spoken[key] = Date.now();
  say(text);
}

// ---------------------------------------------------------------- visning
function command(text, sub, level = 'idle') {
  $('cmdText').textContent = text;
  $('cmdSub').textContent = sub || '';
  $('command').className = level;
}

function renderCommand(s) {
  const mark = activeMark(), plan = plans[0];
  if (!mark) return command('Legg inn banen', 'Hold inne på kartet, eller gå til Bane');
  if (!pos) return command('Start GPS', `Neste merke: ${mark.name}`);
  if (!s) return command('Mangler vind', 'Vent på varselet, eller legg inn vind under Vind');
  if (!plan) return command('Regner…', mark.name);
  if (!plan.ok) return command('Ingen rute', plan.reason);

  const moving = pos.sog > 0.8;
  const tack = currentTack(s);
  // Står vi på layline akkurat nå? Det overstyrer planen.
  if (moving && tack && distance(ll(pos), ll(mark)) > 60) {
    const twa = Math.abs(angDiff(pos.cog, s.twd));
    const p = polarAt(polarSpec(), overWater(s).tws);
    const upwindBoard = twa < p.beat + 15 && Math.abs(angDiff(bearing(ll(pos), ll(mark)), s.twd)) < 90;
    const downBoard = twa > p.gybe - 20 && Math.abs(angDiff(bearing(ll(pos), ll(mark)), s.twd)) > 90;
    if ((upwindBoard || downBoard) && onLayline(ll(pos), ll(mark), s, polarSpec(), tack, 0, settings.performance / 100)) {
      const word = upwindBoard ? 'SLÅ' : 'JIBB';
      sayOnce('layline', `${word} nå. Du er på layline.`);
      return command(`${word} NÅ`, `Layline til ${mark.name}`, 'now');
    }
  }

  const turn = plan.maneuvers.find(m => m.type === 'SLÅ' || m.type === 'JIBB');
  if (plan.tack && tack && plan.tack !== tack && planTack === tack && moving) {
    const word = Math.abs(plan.twa) < 90 ? 'SLÅ' : 'JIBB';
    sayOnce('wrongTack', `${word} nå`);
    return command(`${word} NÅ`, `Ny kurs ${deg(plan.heading)}`, 'now');
  }
  if (turn) {
    const d = distance(ll(pos), ll(turn));
    const secs = moving ? d / pos.sog : (turn.t - nowMs()) / 1000;
    const sub = `${meters(d)} igjen · ny kurs ${deg(turn.heading)}`;
    if (moving && secs < 8) { sayOnce('now', `${turn.type} nå`); return command(`${turn.type} NÅ`, sub, 'now'); }
    if (moving && secs < 35) { sayOnce('soon', `Klar til ${turn.type === 'SLÅ' ? 'slag' : 'jibb'} om ${Math.round(secs / 5) * 5} sekunder`); return command(`${turn.type} om ${clock(secs)}`, sub, 'soon'); }
    return command(`${turn.type} om ${clock(secs)}`, sub);
  }
  return command(`Hold ${deg(plan.heading)}`, `Rett mot ${mark.name}, ingen slag eller jibb`);
}

let announced = '';
// Vises hele tiden, og leses opp én gang per merke når det er under 2,5 minutter igjen
function renderNextLeg() {
  const mark = activeMark(), after = state.marks[state.active + 1], f = field();
  if (!mark || !after || !f) { $('nextLeg').textContent = ''; return; }
  const secs = pos?.sog > 0.8 ? distance(ll(pos), ll(mark)) / pos.sog : null;
  const round = state.active > 0 ? `${mark.name} om ${(mark.side || 'port') === 'port' ? 'babord' : 'styrbord'}. ` : '';
  const leg = nextLeg({
    mark: ll(mark), next: ll(after), wind: overWater(f.sample(mark.lat, mark.lon, nowMs() + (secs || 0) * 1000)),
    polar: polarSpec(), performance: settings.performance / 100, sails: settings.polar,
  });
  $('nextLeg').textContent = `${round}Neste legg: ${leg.text}`;
  const key = `${state.active}:${mark.lat},${mark.lon}`;
  if (state.active > 0 && secs != null && secs < 150 && pos.source !== 'manual' && !(timerEnd && nowMs() < timerEnd) && announced !== key) {
    announced = key;
    say(`${round}Neste legg: ${leg.text.replace(/ \([^)]*\)/g, '').replace('°', ' grader')}`);
  }
}

function render() {
  const s = sampleHere(), mark = activeMark(), plan = plans[0];
  renderCommand(s);
  renderNextLeg();
  renderCorrected();
  $('iSteer').textContent = plan?.ok ? deg(plan.heading) : '–';
  $('iCog').textContent = pos?.sog > 0.4 ? `Din kurs ${deg(pos.cog)}` : '';
  const sog = pos?.sog / KN;
  $('iSog').textContent = pos ? sog.toFixed(1) : '–';
  let pct = '';
  if (s && pos?.sog > 0.4) {
    // Fart gjennom vann ≈ fart over grunn minus strøm
    const v = vec(pos.cog, pos.sog);
    const stw = Math.hypot(v[0] - s.cur[0], v[1] - s.cur[1]) / KN;
    const wind = overWater(s);
    const target = polarAt(polarSpec(), wind.tws).target(angDiff(dirOf(v[0] - s.cur[0], v[1] - s.cur[1]), wind.twd));
    if (target > 0.5) pct = `${Math.round((stw / target) * 100)} % av polar (${target.toFixed(1)})`;
  }
  $('iPct').textContent = pct;
  $('iDist').textContent = pos && mark ? meters(distance(ll(pos), ll(mark))) : '–';
  $('iBrg').textContent = pos && mark ? `Peiling ${deg(bearing(ll(pos), ll(mark)))}` : '';
  $('iEta').textContent = plan?.ok ? clock(plan.seconds) : '–';
  $('iLeg').textContent = mark ? `${state.active + 1}/${state.marks.length} ${mark.name}` : '';
  $('iWind').textContent = s ? `${(s.tws * KN).toFixed(1)} m/s ${deg(s.twd)}` : '–';
  const o = activeObs();
  const age = o ? Math.max(0, Math.round((Date.now() - o.t) / 60000)) : null;
  const gust = s?.gust ? ` · kast ${(s.gust * KN).toFixed(0)}` : '';
  $('iWindSrc').textContent = !s ? '' : settings.windSource === 'boat'
    ? (o && age < 90 ? `Båtmåler ${age} min siden` : 'Båtmåler: ingen måling')
    : settings.windSource === 'corrected' ? (o ? `Rettet mot fyr, ${age} min siden` : 'Ingen fersk fyrmåling: varsel')
    : settings.windSource === 'station' ? (o ? `${o.name}, ${age} min siden` : 'Ingen fersk måling: varsel')
    : o ? `Hentet, ${age} min gammel${gust}` : `Varsel${gust}`;
  const here = pos || activeMark() || state.marks[0];
  if (s && here && modelGap(weather?.points, here.lat, here.lon, Date.now())?.disagree) $('iWindSrc').textContent += ' · modellene uenige';
  const cur = s ? Math.hypot(...s.cur) : 0;
  $('iCur').textContent = s && dataGaps(weather?.points, nowMs())?.current !== 'none' ? `${(cur / KN).toFixed(1)} kn` : '–';
  const shift = state.shift;
  $('iShift').textContent = shift != null && Math.abs(shift) >= 3 ? `${shift > 0 ? 'LØFT' : 'HEADER'} ${Math.abs(shift)}°` : s && cur > 0.02 ? `mot ${deg(Math.atan2(s.cur[0], s.cur[1]) * 180 / Math.PI)}` : '';

  let compare = '';
  const t = plan?.tacks;
  if (t?.port && t?.starboard && Math.abs(t.port - t.starboard) >= 8) {
    const better = t.port < t.starboard ? 'Babord' : 'Styrbord';
    compare = `${better} halser først sparer ${clock(Math.abs(t.port - t.starboard))}`;
  } else if (t?.port && t?.starboard) compare = 'Begge halser er omtrent like raske nå';
  $('tackCompare').textContent = compare;
  $('planInfo').textContent = plan?.ok ? `${meters(plan.meters)} å seile · ${plan.maneuvers.filter(m => m.type === 'SLÅ' || m.type === 'JIBB').length} slag/jibb · ${plan.kept ? 'planen beholdt' : 'ny plan'} · ${POLARS[settings.polar].label}${crewCfg() ? ` · justert for ${settings.crew} mann` : ''}` : '';

  const warnings = [];
  if (pos?.sog > 0.8 && shoal.distance != null) warnings.push(`⚠ GRUNT FORUT: ca. ${shoal.distance} m`);
  if (shoal.here) warnings.push('⚠ Kartet viser grunnere enn 2,5 m her');
  if (plan?.shallow) warnings.push('⚠ Fant ingen rute med 2,5 m dybde. Ruten tar ikke hensyn til grunner – sjekk kartet');
  if (landInfo && !landInfo.depth) warnings.push('Dybdedata mangler: ruten tar ikke hensyn til grunner');
  if (weatherError) warnings.push(weatherError);
  const gaps = dataGaps(weather?.points, nowMs(), plan?.ok ? plan.points[plan.points.length - 1].t : nowMs());
  if (gaps?.beyond) warnings.push('⚠ Ruten går forbi slutten på værvarselet: vinden holdes på siste verdi');
  if (gaps?.current === 'none') warnings.push('Ingen strømdata: ruten regner uten strøm');
  if (gaps?.current === 'partial') warnings.push('Strøm mangler noen steder (regnes som null der)');
  if (weather && Date.now() - weather.t > 45 * 60000) warnings.push(`Værvarselet er ${Math.round((Date.now() - weather.t) / 60000)} min gammelt`);
  if (pos?.source === 'gps' && Date.now() - pos.t > 10000) warnings.push('GPS har ikke oppdatert på over 10 sekunder');
  if (pos?.source === 'demo') warnings.push('SIMULATOR');
  if (pos && landInfo && !landInfo.covered) warnings.push('Utenfor kartdata: ruten tar IKKE hensyn til land her');
  if (landInfo?.onLand) warnings.push('Posisjonen ser ut til å være på land');
  if (plan?.reducedMargin) warnings.push('Trangt farvann: ruten går nærmere land enn ønsket klaring');
  $('warn').hidden = !warnings.length;
  $('warn').textContent = warnings.join(' · ');
  renderStart(s);
}

function renderStart(s) {
  const left = timerEnd ? (timerEnd - Date.now()) / 1000 : null;
  $('clock').textContent = left == null ? '5:00' : left >= 0 ? clock(Math.ceil(left)) : `+${clock(-left)}`;
  const info = startInfo({
    pos: pos ? ll(pos) : null, pin: state.line.pin, boat: state.line.boat,
    twd: s?.twd, sog: pos?.sog, cog: pos?.cog,
    course: state.marks[1] && state.line.pin ? bearing(state.line.pin, ll(state.marks[1])) : null,
  });
  $('sBias').textContent = info?.favoured ? (info.favoured === 'jevn' ? 'Jevn linje' : `${info.favoured === 'båt' ? 'Startbåt' : 'Pinne'} +${Math.round(info.biasMeters)} m (${Math.round(info.biasDeg)}°)`) : 'Ping begge ender';
  $('sDist').textContent = info?.distance != null ? `${Math.round(info.distance)} m${info.side > 0 ? ' OVER' : ''}` : '–';
  $('sTtl').textContent = info?.timeToLine != null ? clock(info.timeToLine) : '–';
  const burn = left != null && left > 0 && info?.timeToLine != null ? left - info.timeToLine : null;
  $('sBurn').textContent = burn == null ? '–' : burn >= 0 ? clock(burn) : `SENT ${clock(-burn)}`;
}

let correctedShown = '';
function renderCorrected() {
  const started = timerEnd && nowMs() > timerEnd, plan = plans[0];
  // På siste legg etter startskudd er seiltiden kjent: brukt tid + resten av ruten
  const last = started && plan?.ok && state.active === state.marks.length - 1;
  const seconds = last ? (nowMs() - timerEnd) / 1000 + plan.seconds : settings.raceMinutes * 60;
  const list = parseRivals(settings.rivals).map(r => {
    const d = mustBeat(settings.ownFactor, r.factor, seconds), time = clock(Math.abs(d));
    return `<li><b>${esc(r.name)}</b> (${String(r.factor).replace('.', ',')}): ${d > 0 ? `dere må være minst <b>${time}</b> foran i mål` : `dere kan være inntil <b>${time}</b> bak i mål`}</li>`;
  }).join('');
  const info = !list ? '' : last ? `Ved beregnet seiltid ${clock(Math.round(seconds / 10) * 10)}` : `Ved antatt seiltid ${settings.raceMinutes} min`;
  if (info + list === correctedShown) return;
  correctedShown = info + list;
  $('correctedInfo').textContent = info;
  $('corrected').innerHTML = list;
}

function tickTimer() {
  if (!timerEnd) return;
  const left = Math.round((timerEnd - Date.now()) / 1000);
  const calls = { 240: '4 minutter', 180: '3 minutter', 120: '2 minutter', 60: '1 minutt', 30: '30 sekunder', 20: '20', 10: '10', 5: '5', 4: '4', 3: '3', 2: '2', 1: '1', 0: 'Start!' };
  if (calls[left]) sayOnce(`t${left}`, calls[left]);
}

function renderTrend() {
  const tr = windTrend(windLog);
  if (!tr) {
    $('trendText').textContent = $('trendLine').textContent = '';
    $('trendChart').innerHTML = '';
    return;
  }
  const turn = Math.round(tr.slope);
  const text = Math.abs(turn) >= 4 ? `Vinden dreier mot ${turn > 0 ? 'høyre' : 'venstre'}, ${Math.abs(turn)}° på 10 min`
    : tr.swing >= 5 ? `Vinden pendler ±${Math.round(tr.swing)}° rundt ${deg(tr.mean)}` : `Stabil vind rundt ${deg(tr.mean)}`;
  $('trendText').textContent = $('trendLine').textContent = text;
  const end = windLog[windLog.length - 1].t, devs = windLog.map(r => angDiff(r.twd, tr.mean));
  const max = Math.max(15, ...devs.map(Math.abs));
  const points = windLog.map((r, i) => `${(320 - ((end - r.t) / 1200000) * 320).toFixed(1)},${(60 - (devs[i] / max) * 52).toFixed(1)}`).join(' ');
  $('trendChart').innerHTML = `<line x1="0" x2="320" y1="60" y2="60" stroke="#1e3d55"/><polyline points="${points}" fill="none" stroke="#f59e0b" stroke-width="2"/><text x="2" y="12">høyre +${Math.round(max)}°</text><text x="2" y="116">venstre −${Math.round(max)}°</text><text x="318" y="116" text-anchor="end">nå</text>`;
}

// ---------------------------------------------------------------- hendelser
document.querySelectorAll('nav button').forEach(b => {
  b.onclick = () => {
    document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
    document.querySelectorAll('section[data-tab]').forEach(x => { x.hidden = x.dataset.tab !== b.dataset.go; });
    window.scrollTo(0, 0);
    if (b.dataset.go === 'mer') showLog();
    if (b.dataset.go === 'vind') refreshStations();
  };
});
$('gps').onclick = () => {
  if (gpsWatch != null) return stopGps();
  startGps();
};
$('prevMark').onclick = () => setActive(state.active - 1);
$('nextMark').onclick = () => setActive(state.active + 1);

let menuAt = null;
map.on('contextmenu', e => { menuAt = [e.latlng.lat, e.latlng.lng]; $('pointMenu').returnValue = ''; $('pointMenu').showModal(); });
$('pointMenu').onclose = () => {
  const choice = $('pointMenu').returnValue;
  if (!choice || !menuAt) return;
  if (choice === 'boat') placeBoat(menuAt);
  else if (choice === 'pin' || choice === 'boatEnd') { state.line[choice === 'pin' ? 'pin' : 'boat'] = menuAt; courseChanged(); }
  else addMark(menuAt, choice);
};
map.on('dragstart', () => { settings.follow = false; $('follow').checked = false; });
map.on('moveend', () => { drawWind(); if (!pos && !state.marks.length) refreshWeather(); });

const here = () => (pos ? ll(pos) : null);
for (const [id, key] of [['pingPin', 'pin'], ['pingBoat', 'boat']]) {
  $(id).onclick = () => {
    if (!here()) return alert('Start GPS først.');
    state.line[key] = here(); courseChanged(); say(key === 'pin' ? 'Pinne satt' : 'Startbåt satt');
  };
}
document.querySelectorAll('[data-timer]').forEach(b => { b.onclick = () => { timerEnd = Date.now() + b.dataset.timer * 1000; spoken = {}; keepAwake(); render(); }; });
$('timerSync').onclick = () => { if (timerEnd) { timerEnd = Date.now() + Math.round((timerEnd - Date.now()) / 60000) * 60000; render(); } };
$('timerStop').onclick = () => { timerEnd = null; render(); };

$('addHere').onclick = () => (here() ? addMark(here()) : alert('Start GPS først.'));
$('clearCourse').onclick = () => {
  if (!confirm('Slette hele banen og startlinjen?')) return;
  stopDemo(); state.marks = []; state.active = 0; state.line = { pin: null, boat: null };
  courseChanged();
};
$('searchBtn').onclick = async () => {
  const q = $('search').value.trim(), box = $('searchResults');
  if (!q) return;
  let hits = [];
  const pair = parsePair(q);
  if (pair) hits = [{ lat: pair[0], lon: pair[1], name: `${pair[0].toFixed(5)}, ${pair[1].toFixed(5)}` }];
  else {
    box.textContent = 'Søker…';
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=no,se,dk&q=${encodeURIComponent(q)}`);
      hits = (await res.json()).map(r => ({ lat: Number(r.lat), lon: Number(r.lon), name: r.display_name }));
    } catch { box.textContent = 'Søket feilet. Bruk koordinater.'; return; }
  }
  box.textContent = hits.length ? '' : 'Ingen treff';
  for (const h of hits) {
    const b = document.createElement('button');
    b.textContent = `➕ ${h.name}`;
    b.onclick = () => { addMark([h.lat, h.lon], 'runding', h.name.split(',')[0]); map.setView([h.lat, h.lon], 14); box.textContent = 'Lagt til i banen.'; };
    box.append(b);
  }
};
// ---------------------------------------------------------------- innlesing av bane (forhåndsvisning før den tas i bruk)
let found = null, draft = [];
const foundLayer = L.layerGroup().addTo(map);
function showDraft() {
  foundLayer.clearLayers();
  $('foundList').innerHTML = '';
  draft.forEach((m, i) => {
    const li = document.createElement('li');
    const name = document.createElement('input');
    name.value = m.name;
    name.title = `${m.lat.toFixed(5)}, ${m.lon.toFixed(5)}`;
    name.onchange = () => { m.name = name.value.trim() || m.name; showDraft(); };
    const button = (text, fn, disabled) => {
      const b = document.createElement('button');
      b.textContent = text; b.onclick = fn; b.disabled = !!disabled;
      return b;
    };
    const sb = m.side === 'starboard';
    const side = button(sb ? 'Styrbord' : 'Babord', () => { m.side = sb ? 'port' : 'starboard'; showDraft(); });
    side.className = sb ? 'starboard' : 'port';
    side.hidden = i === 0 || i === draft.length - 1;
    li.append(name, side,
      button('↑', () => { draft.splice(i - 1, 0, ...draft.splice(i, 1)); showDraft(); }, i === 0),
      button('✕', () => { draft.splice(i, 1); showDraft(); }));
    $('foundList').append(li);
    L.circleMarker(ll(m), { radius: 8, color: '#38bdf8', fillOpacity: 0.7 }).bindTooltip(document.createTextNode(`${i + 1}. ${m.name}`), { permanent: true }).addTo(foundLayer);
  });
  $('useFound').disabled = draft.length < 2;
}
function pickDraft(i) {
  const course = found.courses[i];
  draft = (course ? course.points : found.marks).map(m => ({ ...m }));
  $('foundNote').textContent = `Fant ${found.marks.length} punkter og ${found.courses.length} ${found.courses.length === 1 ? 'bane' : 'baner'}. Kontroller mot seilingsbestemmelsene.`
    + (course?.missing.length ? ` Mangler posisjon for: ${course.missing.join(', ')}.` : '') + (found.warning ? ` ${found.warning}` : '');
  showDraft();
  if (draft.length) map.fitBounds(draft.map(ll), { padding: [30, 30] });
}
function closeDraft() { found = null; draft = []; foundLayer.clearLayers(); $('found').hidden = true; }
function showFound(result, warning = '') {
  closeDraft();
  found = { ...result, warning };
  const select = $('foundCourse');
  select.replaceChildren(...[...found.courses.map((c, i) => [i, c.name]), [-1, 'Alle punktene i rekkefølge']].map(([v, t]) => new Option(t, v)));
  select.hidden = !found.courses.length;
  $('found').hidden = false;
  pickDraft(Number(select.value));
  $('found').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function readText(text) {
  const result = readCourse(text);
  if (!result.marks.length) return alert('Fant ingen koordinater i teksten.');
  showFound(result, warningFor(text));
}
setupCourseImage({ map, showFound });
$('copyPrompt').onclick = async () => {
  try {
    await navigator.clipboard.writeText(AI_PROMPT);
    $('promptNote').textContent = 'Kopiert. Åpne Claude eller ChatGPT, legg ved bildet, lim inn instruksen, og lim svaret i feltet under.';
  } catch {
    $('coordList').value = AI_PROMPT;
    $('coordList').select();
    $('promptNote').textContent = 'Kopier teksten i feltet under selv. Lim deretter AI-svaret inn i det samme feltet.';
  }
};
$('foundCourse').onchange = e => pickDraft(Number(e.target.value));
$('importList').onclick = () => readText($('coordList').value);
$('readUrl').onclick = async () => {
  let url = $('courseUrl').value.trim();
  if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  $('readUrl').disabled = true;
  try {
    const data = await (await fetch(`api/page?url=${encodeURIComponent(url)}`)).json();
    if (!data.ok) throw new Error(data.error);
    readText(data.text);
  } catch (err) { alert(err.message); }
  $('readUrl').disabled = false;
};
$('dropFound').onclick = closeDraft;
$('useFound').onclick = () => {
  if (found?.warning && !confirm(`${found.warning} Bruke banen likevel?`)) return;
  if (state.marks.length && !confirm('Erstatte banen som ligger inne?')) return;
  setCourse(draft);
  closeDraft();
};
$('importFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const pts = parseFile(await file.text());
    if (pts.length < 2) throw new Error('for få punkter');
    if (pts.length > 40) throw new Error(`filen har ${pts.length} punkter og ser ut som et spor, ikke en bane`);
    setCourse(pts);
  } catch (err) { alert(`Kunne ikke lese filen: ${err.message}`); }
};
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('exportGpx').onclick = () => download('regatta-rute.gpx', toGpx({ marks: state.marks, route: plans.filter(p => p?.ok).flatMap(p => p.points) }));
$('exportTrack').onclick = async () => { // loggen har ett punkt i sekundet; kartsporet brukes bare uten logg
  const logged = await selectedLog().catch(() => []), points = logged.length ? logged : track;
  download(`seilas-${new Date(logged[0]?.t || Date.now()).toISOString().slice(0, 10)}.gpx`, toGpx({ marks: state.marks, track: points }));
};
$('clearTrack').onclick = () => { if (confirm('Slette det seilte sporet?')) { track = []; save('track', track); trackLine.setLatLngs([]); } };

function renderStations() {
  // Hva varselet sa samme sted og tid
  const forecast = s => {
    if (!weather?.points?.some(p => distance([s.lat, s.lon], [p.lat, p.lon]) < 1500)) return '';
    const m = makeField(weather.points)?.sample(s.lat, s.lon, s.t);
    return m ? `<br><small>Varselet sa ${(m.tws * KN).toFixed(1)} m/s fra ${deg(m.twd)}</small>` : '';
  };
  $('stations').innerHTML = !stations.length ? `<li class="muted">${esc(stationError || 'Ingen ferske målinger')}</li>` : stations.map(s =>
    `<li><b>${esc(s.name)}</b>${s.km != null ? ` · ${String(s.km).replace('.', ',')} km` : ''}<br>${s.ws.toFixed(1)} m/s${s.wd != null ? ` fra ${deg(s.wd)}` : ' (uten retning)'}${s.gust != null ? ` · kast ${s.gust.toFixed(0)}` : ''} · ${Math.round((Date.now() - s.t) / 60000)} min siden${LIGHTHOUSES.includes(s.id) ? forecast(s) : ''}</li>`).join('');
}

async function refreshStations() {
  const centre = map.getCenter(); // uten bane og posisjon: stasjonene nær kartutsnittet
  const p = pos || activeMark() || state.marks[0] || { lat: centre.lat, lon: centre.lng };
  try {
    const data = await (await fetch(`api/station?point=${p.lat.toFixed(3)},${p.lon.toFixed(3)}`)).json();
    if (data.ok) { stations = data.stations; stationError = ''; } else stationError = data.error;
    if (['station', 'corrected'].includes(settings.windSource)) planDirty = true;
    if (data.ok) refreshWeather(); // hent varsel også ved fyrene, for sammenligning
  } catch { /* uten dekning: siste måling vises med alder */ }
  renderStations();
}
refreshStations();
setInterval(refreshStations, 5 * 60000);

async function refreshLive() {
  const p = pos || activeMark() || state.marks[0];
  if (!p) return;
  try {
    const data = await (await fetch(`api/wind?point=${p.lat.toFixed(3)},${p.lon.toFixed(3)}`)).json();
    if (!data.ok) return;
    live = { ...data, tws: data.tws / KN }; // tjenesten gir m/s, appen regner i knop
    drawWind(); render();
  } catch { /* uten dekning: siste verdi brukes i inntil 30 min */ }
}

function useWindSource(source) {
  settings.windSource = $('windSource').value = source;
  save('settings', settings);
  planDirty = true;
}

function setObservation(twd, tws) {
  useWindSource('boat');
  const at = pos || activeMark() || state.marks[0] || { lat: map.getCenter().lat, lon: map.getCenter().lng };
  obs = { t: Date.now(), lat: at.lat, lon: at.lon, twd: norm(twd), tws };
  save('obs', obs);
  planDirty = true;
  $('obsInfo').textContent = `Bruker ${deg(obs.twd)}${tws ? ` og ${(tws * KN).toFixed(1)} m/s` : ''}. Varselet tar gradvis over igjen etter ca. 45 min.`;
  drawWind(); render();
}
const lastCal = {};
function calibrate(tack) {
  const s = sampleHere();
  if (!s || recent.length < 5 || !(pos.sog > 0.8)) return alert('Trenger GPS, fart og vinddata. Seil jevnt i 20 sekunder først.');
  const sin = recent.reduce((a, r) => a + Math.sin(r.cog * Math.PI / 180), 0);
  const cos = recent.reduce((a, r) => a + Math.cos(r.cog * Math.PI / 180), 0);
  let twd = windFromCloseHauled(Math.atan2(sin, cos) * 180 / Math.PI, tack, s.tws, polarSpec(), s.cur, pos.sog);
  lastCal[tack] = { twd, t: Date.now() };
  const other = lastCal[-tack];
  if (other && Date.now() - other.t < 10 * 60000) twd = norm(twd + angDiff(other.twd, twd) / 2);
  shifts.reset();
  setObservation(twd, obs?.tws);
}
$('calPort').onclick = () => calibrate(-1);
$('calStarboard').onclick = () => calibrate(1);
$('obsSet').onclick = () => {
  const dir = Number($('obsDir').value), spd = Number($('obsSpd').value);
  if ($('obsDir').value === '') return alert('Legg inn vindretning.');
  setObservation(dir, spd > 0 ? spd / KN : undefined);
};
$('obsClear').onclick = () => { obs = null; save('obs', null); useWindSource('fetched'); $('obsInfo').textContent = 'Bruker hentet vinddata.'; drawWind(); render(); };

for (const id of ['windSource', 'polar', 'performance', 'tackPenalty', 'gybePenalty', 'margin', 'radius', 'mapType', 'voice', 'follow', 'showNext', 'shadow', 'autoShift', 'crew', 'crewKg', 'cockpit', 'crewRoute']) {
  const el = $(id), box = el.type === 'checkbox';
  el[box ? 'checked' : 'value'] = settings[id];
  el.onchange = () => {
    settings[id] = box ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
    save('settings', settings);
    if (id === 'windSource') { planDirty = true; drawWind(); }
    else if (id === 'mapType') setMap(settings.mapType);
    else if (!['voice', 'follow', 'radius'].includes(id)) { plans = []; planDirty = true; drawRoute(); }
    crewShown = ''; render(); drawCrew();
  };
}
for (const id of ['ownFactor', 'raceMinutes', 'rivals']) { // påvirker ikke ruten
  const el = $(id);
  el.value = settings[id];
  el.oninput = () => {
    const value = el.type === 'number' ? Number(el.value) : el.value;
    if (el.type === 'number' && !(value > 0)) return;
    settings[id] = value;
    save('settings', settings); renderCorrected();
  };
}
$('demo').onclick = () => { keepAwake(); startDemo(); };
$('demoCourse').onclick = () => {
  stopDemo();
  state.line = { pin: [59.2012, 10.7648], boat: [59.2018, 10.7678] };
  setCourse([{ lat: 59.2015, lon: 10.7663, name: 'Start' }, { lat: 59.182, lon: 10.752 }, { lat: 59.175, lon: 10.79 }, { lat: 59.2015, lon: 10.7663, name: 'Mål' }]);
};

setInterval(() => { tickTimer(); requestPlan(); render(); renderTrend(); drawCrew(); }, 1000);
setInterval(() => refreshWeather(), 60000);
refreshLive();
setInterval(refreshLive, 60000);
// Vakt mot grunner: se ett minutt fram (minst 150 m) på nåværende kurs
setInterval(() => {
  if (pos && pos.source !== 'manual') worker.postMessage({ probe: { from: ll(pos), cog: pos.cog, reach: Math.max(150, (pos.sog || 0) * 60) } });
  else shoal = { here: false, distance: null };
}, 2000);

setMap(settings.mapType);
$('version').textContent = `Versjon ${VERSION}. Polar: ORC 2026, Late NOR 6263. Kystlinje © OpenStreetMap. Dybder © Kartverket. Vær © MET Norway.`;
trackLine.setLatLngs(track.map(ll));
drawCourse();
if (state.marks.length) map.fitBounds(state.marks.map(ll), { padding: [30, 30] });
renderForecast();
refreshWeather();
render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
showCrew();
