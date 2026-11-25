// Minimal PWA Service Worker (network-first; never caches authenticated API/WS responses)
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
    return; // Never intercept API or auth endpoints
  }
  event.respondWith(fetch(event.request));
});
