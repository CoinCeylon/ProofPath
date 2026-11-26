// Basic Service Worker for ProofPath (Day 1 registration check).
// Full offline shell caching and IndexedDB sync are added on Day 4.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // Pass-through for now
});