// Tako PWA Service Worker + WebRTC P2P Media & Host-Served UI Bundle Bridge
const HOST_UI_HTML_CACHE = 'tako-host-ui-html-v1';
const HOST_UI_ASSETS_CACHE = 'tako-host-ui-assets-v1';

let activeP2PClientId = null;
let activeHostBuildId = '';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'TAKO_P2P_STATUS') return;
  if (data.active && event.source && event.source.id) {
    activeP2PClientId = event.source.id;
    activeHostBuildId = data.hostBuildId || '';
  } else if (!data.active && event.source && event.source.id === activeP2PClientId) {
    activeP2PClientId = null;
    activeHostBuildId = '';
  }
});

// Always prefer the top-level window holding the RTCPeerConnection, even when
// a request originates from inside the `/__tako_host_ui/<buildId>/` iframe.
async function resolveP2PClient(fallbackId) {
  if (activeP2PClientId) {
    const c = await self.clients.get(activeP2PClientId);
    if (c) return c;
    activeP2PClientId = null;
  }
  const allWindows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const topLevel = allWindows.find((w) => w.frameType === 'top-level');
  if (topLevel) return topLevel;
  if (fallbackId) {
    const c = await self.clients.get(fallbackId);
    if (c) return c;
  }
  return allWindows[0] || null;
}

function bridgeP2PFetch(client, method, pathAndQuery, headers) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    let streamController = null;
    let headResolved = false;
    const timer = setTimeout(() => {
      if (!headResolved) {
        reject(new Error('P2P bridge did not respond'));
        channel.port1.close();
      }
    }, 20_000);

    channel.port1.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'head') {
        clearTimeout(timer);
        const bodyStream = new ReadableStream({
          start(controller) {
            streamController = controller;
          },
        });
        headResolved = true;
        const status = msg.status || 200;
        resolve(
          new Response(status === 204 || status === 304 ? null : bodyStream, {
            status,
            headers: msg.headers || {},
          }),
        );
      } else if (msg.type === 'chunk' && streamController && msg.buffer) {
        streamController.enqueue(new Uint8Array(msg.buffer));
      } else if (msg.type === 'end') {
        clearTimeout(timer);
        try {
          if (streamController) streamController.close();
        } catch {}
        channel.port1.close();
      } else if (msg.type === 'error') {
        clearTimeout(timer);
        const err = new Error(msg.error || 'P2P stream failed');
        if (!headResolved) reject(err);
        else {
          try {
            if (streamController) streamController.error(err);
          } catch {}
        }
        channel.port1.close();
      }
    };

    client.postMessage(
      {
        type: 'TAKO_SW_FETCH',
        method: method || 'GET',
        path: pathAndQuery,
        headers: headers || {},
      },
      [channel.port2],
    );
  });
}

function extractRequestHeaders(request) {
  const headers = {};
  request.headers.forEach((v, k) => {
    headers[k] = v;
  });
  return headers;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // 1. Host-Served UI Entry HTML (`/__tako_host_ui/<buildId>/index.html`)
  if (url.pathname.startsWith('/__tako_host_ui/')) {
    event.respondWith(
      (async () => {
        const htmlCache = await caches.open(HOST_UI_HTML_CACHE);
        const cached = await htmlCache.match(url.pathname);
        if (cached) return cached;

        const client = await resolveP2PClient(event.clientId);
        if (!client) {
          return new Response('P2P Host disconnected', { status: 503 });
        }
        const manifestRes = await bridgeP2PFetch(client, 'GET', '/api/v1/ui-bundle/manifest', {});
        if (!manifestRes.ok) {
          return new Response('Failed to load UI bundle from host', { status: 502 });
        }
        const manifest = await manifestRes.json();
        const htmlResp = new Response(manifest.index_html || '', {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
        await htmlCache.put(url.pathname, htmlResp.clone());
        return htmlResp;
      })(),
    );
    return;
  }

  // 2. Raw Workspace Media / Images / Videos / PDFs & Host UI Static Assets
  let fromHostUiFrame = (event.request.referrer || '').includes('/__tako_host_ui/');
  const isHostStaticCandidate =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/tako-icon.svg' ||
    url.pathname === '/manifest.webmanifest';
  const isRawMedia = url.pathname.startsWith('/api/v1/workspace/file/raw');

  if (isRawMedia || isHostStaticCandidate) {
    event.respondWith(
      (async () => {
        if (!fromHostUiFrame && event.clientId) {
          const sender = await self.clients.get(event.clientId);
          if (sender && sender.url && sender.url.includes('/__tako_host_ui/')) {
            fromHostUiFrame = true;
          }
        }
        const isP2PActive = Boolean(activeP2PClientId || fromHostUiFrame);

        if (isRawMedia && isP2PActive) {
          const client = await resolveP2PClient(event.clientId);
          if (!client) return fetch(event.request);
          return bridgeP2PFetch(
            client,
            event.request.method || 'GET',
            url.pathname + url.search,
            extractRequestHeaders(event.request),
          );
        }

        const isHostStaticAsset =
          (Boolean(activeHostBuildId) || fromHostUiFrame) &&
          isHostStaticCandidate &&
          event.request.method === 'GET';

        if (isHostStaticAsset) {
          const cacheKey = new Request(url.origin + url.pathname, { method: 'GET' });
          const assetCache = await caches.open(HOST_UI_ASSETS_CACHE);
          const cached = await assetCache.match(cacheKey);
          if (cached) return cached;

          const client = await resolveP2PClient(event.clientId);
          if (client) {
            try {
              const p2pRes = await bridgeP2PFetch(
                client,
                'GET',
                `/api/v1/ui-bundle/asset?path=${encodeURIComponent(url.pathname)}`,
                {},
              );
              if (p2pRes.status === 200) {
                if (url.pathname.startsWith('/assets/')) {
                  const cloneForCache = p2pRes.clone();
                  event.waitUntil(assetCache.put(cacheKey, cloneForCache));
                }
                return p2pRes;
              }
            } catch {
              // Fall back to origin server if P2P asset fetch fails
            }
          }
        }

        return fetch(event.request);
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
    return;
  }
  event.respondWith(fetch(event.request));
});
