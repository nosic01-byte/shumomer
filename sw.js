// Шумомер Промвент — работа без интернета: все файлы программы кладутся в кэш при установке.
// Новая версия = новое имя кэша (VERSION держать равной VERSION в app.js).
const VERSION = '0.1.1';
const CACHE = 'shumomer-' + VERSION;
const FILES = ['./', 'index.html', 'app.js', 'dsp.js', 'files.js', 'worklet.js', 'help.html', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('shumomer-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
