const CACHE_NAME = 'gladiator-pilot-20261213154007';
const NAV_TIMEOUT_MS = 2500;
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './gladiator-icon.svg',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Pre-cache both core shell AND hashed ./assets/*.js & ./assets/*.css bundles on very first install
// so Airplane Mode / zero-signal trail use works after opening the app just once!
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(CORE_ASSETS);
      try {
        const htmlResp = await fetch('./index.html', { cache: 'no-cache' });
        const html = await htmlResp.text();
        const assetMatches = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+)"/g)].map(
          (m) => m[1]
        );
        if (assetMatches.length > 0) {
          await cache.addAll([...new Set(assetMatches)]);
        }
      } catch {
        // Ignore if offline during install
      }
      // Activate immediately on first install; on updates wait for explicit SKIP_WAITING
      // so an active OBD/UDS session is never disrupted mid-write.
      if (!self.registration.active) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(input, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // 1. Cache-First for immutable hashed assets and icons/manifest/fonts
  const isImmutableAsset =
    url.pathname.includes('/assets/') ||
    /\.(png|svg|webmanifest|woff2?)$/i.test(url.pathname);

  if (isImmutableAsset) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // 2. Network-First with 2500ms Lie-Fi timeout for navigations / index.html
  const isNavigation =
    event.request.mode === 'navigate' || url.pathname.endsWith('/index.html');

  if (isNavigation) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetchWithTimeout(event.request.url, NAV_TIMEOUT_MS);
          if (response && response.status === 200) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put('./index.html', response.clone()).catch(() => undefined);
            return response;
          }
          const fallback =
            (await caches.match(event.request)) || (await caches.match('./index.html'));
          return fallback || response;
        } catch {
          return (
            (await caches.match(event.request)) ||
            (await caches.match('./index.html')) ||
            Response.error()
          );
        }
      })()
    );
    return;
  }

  // 3. Other same-origin GET requests (non-navigation JS/CSS/etc.):
  //    NEVER fall back to ./index.html (avoids HTML-as-JS MIME crash).
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(async () => (await caches.match(event.request)) || Response.error())
  );
});
