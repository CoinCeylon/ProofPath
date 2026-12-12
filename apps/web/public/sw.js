// ProofPath service worker (28 Nov): keeps the app shell on this phone, so
// the app opens with no network and the signed handovers waiting in the
// outbox can still be seen and sent once the network is back.
//
//   - Pages, scripts, styles and the manifest are cached as they load.
//   - The network is tried first, so an update shows at once; with no
//     network, the cached copy is used (any page falls back to the app).
//   - /api is never cached: custody answers must always come live from the
//     coordinator. Nor is /chain: seal reads must always come live from the
//     chain.

const CACHE = 'proofpath-shell-v4';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/favicon.svg', '/school-run.svg', '/developer.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith('proofpath-shell-') && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

/** Only this app's own GET requests are cached, never the coordinator API or the chain reader. */
function isShellRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  return !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/chain/');
}

async function fromCache(request) {
  const cached = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
  if (cached) return cached;
  if (request.mode === 'navigate') {
    const shell = (await caches.match('/index.html')) || (await caches.match('/'));
    if (shell) return shell;
  }
  return new Response('ProofPath is offline and this file is not on the phone yet.', {
    status: 503,
    headers: { 'content-type': 'text/plain' },
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isShellRequest(request)) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      })
      .catch(() => fromCache(request)),
  );
});
