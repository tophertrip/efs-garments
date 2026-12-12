/* EFS Garments service worker.
 * Goals: make the app installable (PWA) and give a light offline fallback,
 * WITHOUT ever serving a stale app shell or caching API data.
 *
 * Strategy:
 *   - Navigations (HTML): network-first, fall back to the last cached index.html
 *     when offline. New deploys are always picked up while online.
 *   - Hashed build assets (/assets/*): cache-first — safe because Vite gives
 *     every build a new content-hashed filename, so a cached file is immutable.
 *   - API calls (/api/*) and cross-origin requests: never touched by the SW.
 */
const VERSION = 'v1';
const CACHE = 'efs-cache-' + VERSION;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith('efs-cache-') && k !== CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // leave cross-origin alone
  if (url.pathname.startsWith('/api')) return; // never cache API responses

  // App navigations: network-first with offline fallback to cached shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const net = await fetch(req);
          cache.put('/index.html', net.clone());
          return net;
        } catch {
          const cached = await cache.match('/index.html');
          return cached || Response.error();
        }
      })()
    );
    return;
  }

  // Immutable hashed assets: cache-first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const net = await fetch(req);
        if (net && net.ok) cache.put(req, net.clone());
        return net;
      })()
    );
  }
});
