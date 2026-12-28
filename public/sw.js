// Appen skal virke uten dekning: skallet og kystlinjen lagres på telefonen.
const SHELL = 'regatta-36.18.0';
const TILES = 'regatta-tiles';
const ASSETS = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'icon-192.png', 'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs',
  ...['app', 'worker', 'router', 'polar', 'geo', 'land', 'wind', 'tactics', 'io', 'coursetext', 'courseimage', 'georef', 'pdftext', 'crew', 'crewpolar', 'sailtest', 'racelog', 'briefing', 'shadow', 'rounding'].map(n => `js/${n}.js`), 'data/coast.json', 'data/depth.json'];

self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== SHELL && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()),
));

async function network(request) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(request, { signal: AbortSignal.timeout(4000) });
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch {
    return (await cache.match(request)) || Response.error();
  }
}

async function tile(request) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') {
    cache.put(request, res.clone());
    cache.keys().then(keys => { if (keys.length > 1500) keys.slice(0, 200).forEach(k => cache.delete(k)); });
  }
  return res;
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) {
    if (url.pathname.includes('/api/')) return;
    // Kystlinjen er stor og endres sjelden: fra lager først
    e.respondWith(url.pathname.includes('/data/') ? caches.match(e.request).then(h => h || network(e.request)) : network(e.request));
  } else if (/tile|arcgisonline|kartverket|geonorge|openseamap/.test(url.host)) {
    e.respondWith(tile(e.request));
  }
});
