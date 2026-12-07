// Hub shell assets come from Hub; namespaced workspace assets come only from
// the authenticated PC selected by the exact top-level Hub tab.
const HTML_CACHE = 'tako-host-ui-html-v2';
const ASSET_CACHE = 'tako-host-ui-assets-v2';
const PREFIX = '/__tako_host_ui/';
const sessions = new Map();
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (['tako-host-ui-html-v1', 'tako-host-ui-assets-v1'].includes(key))
          await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type === 'TAKO_SW_HELLO') {
    event.ports?.[0]?.postMessage({ version: 2 });
    return;
  }
  if (data?.type !== 'TAKO_P2P_STATUS' || !event.source?.id) return;
  if (!data.hostUIRoot) {
    sessions.delete(event.source.id);
    return;
  }
  const route = parseRoute(data.hostUIRoot);
  if (!route || route.scope !== data.scope) return;
  sessions.set(event.source.id, {
    root: data.hostUIRoot,
    scope: data.scope,
    active: !!data.active,
  });
});
function parseRoute(path) {
  const match = /^\/__tako_host_ui\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/.exec(path);
  if (!match) return null;
  return {
    scope: match[1],
    host: match[2],
    build: match[3],
    asset: match[4],
    root: `${PREFIX}${match[1]}/${match[2]}/${match[3]}/`,
  };
}
async function ownerFor(route) {
  for (const [id, session] of sessions) {
    if (session.root !== route.root) continue;
    const client = await self.clients.get(id);
    if (!client) {
      sessions.delete(id);
      continue;
    }
    return { client, session };
  }
  // A worker may be terminated between requests. Ask top-level Hub windows to
  // reannounce, then wait briefly; never select an arbitrary top-level client.
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows)
    if (client.frameType === 'top-level') client.postMessage({ type: 'TAKO_SW_REANNOUNCE' });
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    for (const [id, session] of sessions)
      if (session.root === route.root) {
        const client = await self.clients.get(id);
        if (client) return { client, session };
      }
  }
  return null;
}
function bridge(owner, path, request) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    let stream,
      head = false,
      timer;
    const armTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!head) reject(new Error('PC did not respond'));
        try {
          stream?.error(new Error('PC stream timed out'));
        } catch {}
        channel.port1.close();
      }, 20000);
    };
    armTimeout();
    channel.port1.onmessage = (event) => {
      const message = event.data;
      if (message?.type === 'head' || message?.type === 'chunk') armTimeout();
      if (message?.type === 'head') {
        head = true;
        const body = new ReadableStream({
          start(controller) {
            stream = controller;
          },
          cancel() {
            clearTimeout(timer);
            channel.port1.close();
          },
        });
        const status = message.status || 200;
        resolve(
          new Response([204, 304].includes(status) ? null : body, {
            status,
            headers: message.headers || {},
          }),
        );
      } else if (message?.type === 'chunk' && message.buffer)
        stream?.enqueue(new Uint8Array(message.buffer));
      else if (message?.type === 'end') {
        clearTimeout(timer);
        try {
          stream?.close();
        } catch {}
        channel.port1.close();
      } else if (message?.type === 'error') {
        clearTimeout(timer);
        const error = new Error(message.error || 'PC request failed');
        if (!head) reject(error);
        else
          try {
            stream?.error(error);
          } catch {}
        channel.port1.close();
      }
    };
    owner.client.postMessage(
      {
        type: 'TAKO_SW_FETCH',
        scope: owner.session.scope,
        method: request?.method || 'GET',
        path,
        headers: request ? Object.fromEntries(request.headers) : {},
      },
      [channel.port2],
    );
  });
}
async function pcAsset(route, event) {
  const owner = await ownerFor(route);
  if (!owner || !owner.session.active)
    return new Response('PC connection unavailable', { status: 503 });
  if (!route.asset || route.asset === 'index.html') {
    const html = await (await caches.open(HTML_CACHE)).match(route.root + 'index.html');
    return html || new Response('PC interface must be loaded again', { status: 503 });
  }
  const asset = '/' + route.asset;
  if (!/^\/(assets\/|icons\/|tako-icon\.svg$|manifest\.webmanifest$)/.test(asset))
    return new Response('Invalid PC asset', { status: 404 });
  const cache = await caches.open(ASSET_CACHE);
  const key = new Request(
    self.location.origin + `/__tako_cached/${route.host}/${route.build}${asset}`,
  );
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await bridge(owner, '/api/v1/ui-bundle/asset?path=' + encodeURIComponent(asset));
  if (response.ok && asset.startsWith('/assets/'))
    event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
  return response;
}
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const direct = parseRoute(url.pathname);
  if (direct) {
    event.respondWith(
      pcAsset(direct, event).catch(() => new Response('PC asset unavailable', { status: 502 })),
    );
    return;
  }
  // Raw media and root-relative assets requested by the PC iframe belong to
  // that iframe's session, not to whichever PC another tab last selected.
  const staticPath = /^\/(assets\/|icons\/|tako-icon\.svg$|manifest\.webmanifest$)/.test(
    url.pathname,
  );
  const media = url.pathname.startsWith('/api/v1/workspace/file/raw');
  if (!staticPath && !media) return;
  event.respondWith(
    (async () => {
      const client = event.clientId ? await self.clients.get(event.clientId) : null;
      const refRoute = client?.url ? parseRoute(new URL(client.url).pathname) : null;
      const route =
        refRoute ||
        (event.request.referrer ? parseRoute(new URL(event.request.referrer).pathname) : null);
      if (!route) return fetch(event.request); // This request belongs to the Hub shell.
      if (staticPath) return pcAsset({ ...route, asset: url.pathname.slice(1) }, event);
      const owner = await ownerFor(route);
      if (!owner?.session.active) return new Response('PC connection unavailable', { status: 503 });
      return bridge(owner, url.pathname + url.search, event.request);
    })().catch(() => new Response('PC request unavailable', { status: 502 })),
  );
});
