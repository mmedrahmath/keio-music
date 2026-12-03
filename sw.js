// Keio Music service worker — caches the app shell for offline open.
// Audio streams and API calls are never cached here.
const CACHE = 'keio-music-v1';
const SHELL = [
  '.', 'index.html', 'css/app.css',
  'js/app.js', 'js/player.js', 'js/library.js', 'js/lyrics.js', 'js/roman.js',
  'js/stats.js', 'js/quiz.js', 'js/radio.js', 'js/youtube.js', 'js/storage.js',
  'manifest.webmanifest', 'icons/icon-192.svg', 'icons/icon-512.svg', 'icons/icon-maskable-512.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never intercept audio streams, range requests, or cross-origin APIs.
  if (req.headers.has('range')) return;
  if (url.origin !== self.location.origin) return;
  if (/\.(mp3|m4a|ogg|wav|aac|opus)$/i.test(url.pathname)) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('index.html', copy));
        return res;
      }).catch(() => caches.match('index.html'))
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }))
  );
});
