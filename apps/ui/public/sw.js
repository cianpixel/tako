// Tako PWA Service Worker + WebRTC P2P Media Stream Bridge
let activeP2PClientId = null;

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
  } else if (!data.active && event.source && event.source.id === activeP2PClientId) {
    activeP2PClientId = null;
  }
});

async function resolveP2PClient(requesterId) {
  if (requesterId) {
    const c = await self.clients.get(requesterId);
    if (c) return c;
  }
  if (activeP2PClientId) {
    const c = await self.clients.get(activeP2PClientId);
    if (c) return c;
    activeP2PClientId = null;
  }
  return null;
}

function bridgeP2PMediaFetch(client, request, url) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    let streamController = null;
    let headResolved = false;

    const headers = {};
    request.headers.forEach((v, k) => {
      headers[k] = v;
    });

    channel.port1.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'head') {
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
        try {
          if (streamController) streamController.close();
        } catch {}
        channel.port1.close();
      } else if (msg.type === 'error') {
        const err = new Error(msg.error || 'P2P media stream failed');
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
        method: request.method || 'GET',
        path: url.pathname + url.search,
        headers,
      },
      [channel.port2],
    );
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/v1/workspace/file/raw')) {
    if (activeP2PClientId) {
      event.respondWith(
        (async () => {
          const client = await resolveP2PClient(event.clientId);
          if (!client) return fetch(event.request);
          return bridgeP2PMediaFetch(client, event.request, url);
        })(),
      );
      return;
    }
  }
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
    return; // Never cache API or auth endpoints
  }
  event.respondWith(fetch(event.request));
});
