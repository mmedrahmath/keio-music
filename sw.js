// Keio Music service worker — caches the app shell for offline open.
// Audio streams and API calls are never cached here.
// Bump CACHE on every release so returning browsers pick up new code.
const CACHE = 'keio-music-v19';
const SHELL = [
  '.', 'index.html', 'css/app.css',
  'js/app.js', 'js/icons.js', 'js/player.js', 'js/library.js', 'js/lyrics.js', 'js/roman.js',
  'js/stats.js', 'js/quiz.js', 'js/radio.js', 'js/youtube.js', 'js/browse.js', 'js/ai.js', 'js/storage.js',
  'manifest.webmanifest', 'icons/icon-192.svg', 'icons/icon-512.svg', 'icons/icon-maskable-512.svg',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // Precache with cache:'reload' so a fresh SW never precaches stale
  // HTTP-cached copies of the shell.
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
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
      fetch(req, { cache: 'no-cache' }).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('index.html', copy));
        return res;
      }).catch(() => caches.match('index.html'))
    );
    return;
  }
  // Code & styles: network-first with revalidation so a new deploy is
  // live on the very next load; the cache is only an offline fallback.
  // (Stale-while-revalidate + the host's 10-minute HTTP cache could pin
  // old code across several loads.)
  if (/\.(js|css|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' }).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req))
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
