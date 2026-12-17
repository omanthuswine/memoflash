const CACHE_NAME = 'memoflash-static-v17';
const CORE_ASSETS = [
  './',
  './index.html',
  './style.css',
  './focus.css',
  './money.css',
  './timetable.css',
  './enhancements.css',
  './notes-pro.css',
  './app.js',
  './study-write.js',
  './notes-organizer.js',
  './notes-ink.js',
  './memoflash-blocker/schedule.js',
  './focus.js',
  './focus-plan.js',
  './money.js',
  './timetable.js',
  './enhancements.js',
  './sync-merge.js',
  './gdrive-sync.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/katex/katex.min.css',
  './vendor/katex/katex.min.js',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.all(
        CORE_ASSETS.map(url =>
          fetch(new Request(url, { cache: 'reload' }))
            .then(res => (res && res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith('memoflash-static-') && k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  const isCacheFirst = url.pathname.includes('/vendor/katex/fonts/') || url.pathname.includes('/icons/');

  if (isCacheFirst) {
    event.respondWith(
      caches.match(req).then(cached => cached || fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
        }
        return res;
      }))
    );
    return;
  }

  // Network-first with HTTP cache bypass for HTML/CSS/JS so updates on GitHub Pages apply immediately
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then(res => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached) return cached;
        if (req.mode === 'navigate') return caches.match('./index.html', { ignoreSearch: true });
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
  );
});
