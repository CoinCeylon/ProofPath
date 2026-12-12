// ProofPath service worker (28 Nov): keeps the app shell on this phone, so
// the app opens with no network and the signed handovers waiting in the
// outbox can still be seen and sent once the network is back.
//
//   - On install the page, the manifest, the images and the built scripts
//     and styles index.html names (/assets/...) are saved, so the app opens
//     offline after its first visit. The first page load runs before the
//     worker controls it, so without this the script was only saved on a
//     second online load and an offline open showed a blank page.
//   - Pages, scripts, styles and the manifest are also cached as they load.
//   - The network is tried first, so an update shows at once; with no
//     network, the cached copy is used (any page falls back to the app).
//   - /api is never cached: custody answers must always come live from the
//     coordinator. Nor is /chain: seal reads must always come live from the
//     chain.

const CACHE = 'proofpath-shell-v5';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/favicon.svg', '/school-run.svg', '/developer.svg'];

/** The built files the page loads: Vite writes them as /assets/... in index.html. */
async function builtAssets() {
  const res = await fetch('/index.html', { cache: 'no-store' });
  if (!res.ok) return [];
  const html = await res.text();
  return [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        await cache.addAll(SHELL);
        await cache.addAll(await builtAssets());
      })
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