import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { transpile } from './helpers/transpile.mjs';

const [hubURL, hostID, publicKey, token, expectedPolicy] = process.argv.slice(2);
const compile = (path) =>
  transpile(readFileSync(new URL(path, import.meta.url), 'utf8'), { format: 'cjs' }).outputText;
const window = new EventTarget(),
  document = new EventTarget();
document.visibilityState = 'visible';
document.querySelector = () => ({ getAttribute: () => 'relay-test' });
window.parent = window;
window.isSecureContext = true;
window.location = { origin: hubURL };
window.setTimeout = setTimeout;
window.clearTimeout = clearTimeout;
window.setInterval = (fn, ms) => {
  const timer = setInterval(fn, ms);
  timer.unref();
  return timer;
};
const storage = new Map();
let sentFrames = 0,
  receivedFrames = 0, sentAcks = 0, receivedAcks = 0;
class Socket extends WebSocket {
  constructor(...args) {
    super(...args);
    this.addEventListener('message', (e) => {
      const frame=JSON.parse(e.data);
      if (frame.type === 'relay.data') receivedFrames++;
      if (frame.type === 'relay.ack') receivedAcks++;
      if (frame.type === 'relay.answer') assert.equal(frame.flow_control,'socket-v1');
    });
  }
  send(value) {
    const env = JSON.parse(value);
    if (env.type === 'relay.ack') sentAcks++;
    if (env.type === 'relay.data') {
      sentFrames++;
      assert.ok(!value.includes('small-output'));
      assert.ok(!value.includes('/api/v1/'));
    }
    return super.send(value);
  }
}
const globals = {
  MessageChannel,
  window,
  document,
  navigator: {serviceWorker:{register:async()=>({}),controller:{postMessage(message,ports){if(message.type==='TAKO_SW_HELLO')ports[0].postMessage({version:2,loader_version:3});}},addEventListener(){},removeEventListener(){}}},
  caches: {open:async()=>({put:async()=>{}})},
  crypto: webcrypto,
  exports: {},
  require: () => {},
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
  WebSocket: Socket,
  RTCPeerConnection: class {
    constructor() {
      throw new Error('UDP/WebRTC blocked in test');
    }
  },
  Event,
  MessageEvent,
  CloseEvent: class extends Event {},
  Request,
  Response,
  ReadableStream,
  AbortController,
  AbortSignal,
  DOMException,
  ArrayBuffer,
  Uint8Array,
  DataView,
  TextEncoder,
  TextDecoder,
  URL,
  URLSearchParams,
  Map,
  Blob,
  btoa,
  atob,
  console,
  setTimeout,
  clearTimeout,
};
const settingsContext = vm.createContext({ ...globals, exports: {} });
vm.runInContext(compile('../../../packages/remote/src/relaySettings.ts'), settingsContext);
const relayContext = vm.createContext({
  ...globals,
  exports: {},
  require: () => settingsContext.exports,
});
vm.runInContext(compile('../../../packages/remote/src/relayTransport.ts'), relayContext);
const relayPolicies = [];
const NativeRelay = relayContext.exports.RelayTransport;
relayContext.exports.RelayTransport = class extends NativeRelay {
  constructor(...args) {
    super(...args);
    relayPolicies.push(args[3]);
  }
};
const directContext = vm.createContext({...globals,exports:{},require: name => name==='./relayTransport'?relayContext.exports:settingsContext.exports});
vm.runInContext(compile('../../../packages/remote/src/directRoutes.ts'),directContext);
const hubStore = {
  normalizeOrigin: (value) => value,
  getSavedHubSessionToken: () => token,
  loadSavedQRCredentials: () => [],
};
const context = vm.createContext({
  ...globals,
  exports: {},
  require: (name) =>
    name === './directRoutes' ? directContext.exports : name === './relayTransport'
      ? relayContext.exports
      : name === './relaySettings'
        ? settingsContext.exports
        : hubStore,
});
vm.runInContext(compile('../../../packages/remote/src/p2pSession.ts'), context);
const session = context.exports.p2pSession;
try {
  await session.connect(hubURL, {
    id: hostID,
    name: 'Test PC',
    public_key: publicKey,
    online: true,
  });
  assert.equal(session.getState().routeMode, 'hub');
  if (expectedPolicy)
    assert.deepEqual(
      JSON.parse(JSON.stringify(relayPolicies[0])),
      JSON.parse(expectedPolicy),
      'relay must use the administrator policy',
    );
  assert.ok(session.isActive());
  const health = await session.fetchOverP2P('/api/v1/health');
  assert.deepEqual(await health.json(), { status: 'ok' });
  // The PC UI loads many entry chunks at once. Cover cold-cache asset responses
  // through the actual relay, not just small JSON and client-to-host uploads.
  await Promise.all(Array.from({ length: 8 }, async (_, index) => {
    const response = await session.fetchOverP2P('/api/v1/ui-bundle/asset?path=' + encodeURIComponent(`/assets/chunk-${index}.js`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'text/javascript');
    const text = await response.text();
    assert.equal(text, '// PC interface asset\n'.repeat(60000), 'parallel UI downloads must remain complete and ordered');
  }));
  const upload = new Uint8Array(6 * 1024 * 1024);
  for (let i = 0; i < upload.length; i++) upload[i] = i % 251;
  const echoRequest = session.fetchOverP2P('/api/v1/echo', { method: 'POST', body: upload });
  const rpcBurst = Promise.all(Array.from({length: 32}, async () => {
    const reply = await session.fetchOverP2P('/api/v1/health');
    assert.deepEqual(await reply.json(), {status:'ok'});
  }));
  const [echo] = await Promise.all([echoRequest, rpcBurst]);
  assert.deepEqual(
    new Uint8Array(await echo.arrayBuffer()),
    upload,
    'large upload must keep chunk order with bounded queues',
  );
  const socket = session.openRealtimeSocket('/api/v1/terminals/test/stream');
  let replayBytes = 0,
    messages = 0,
    keyboardEcho = false;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('terminal relay timed out')), 10000);
    socket.onerror = () => reject(new Error('terminal socket error'));
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') {
        if (event.data === 'keyboard input') {
          keyboardEcho = true;
          return;
        }
        assert.deepEqual(JSON.parse(event.data), { t: 'small-output' });
        messages++;
        if (messages === 100) socket.send('keyboard input');
      } else if (keyboardEcho) {
        assert.equal(new TextDecoder().decode(event.data), 'live output');
        clearTimeout(timer);
        resolve();
      } else replayBytes += event.data.byteLength;
    };
  });
  assert.equal(replayBytes, 2 << 20);
  assert.equal(messages, 100);
  socket.close();
  // Packet counts include bulk transfers and depend on scheduling/network load.
  // relayTransport.test.mjs verifies congestion and ordered delivery in isolation; this test checks
  // complete, ordered delivery through the actual host and Hub.
  console.log(
    `Encrypted Hub relay passed: 8 concurrent 1.2 MiB UI assets, 32 concurrent RPCs during 6 MiB upload, 2 MiB replay, 100 immediate messages, keyboard echo (${sentFrames} client / ${receivedFrames} host encrypted envelopes).`,
  );
  assert.equal(sentAcks,0,'updated client sends without relay ACKs');
  assert.equal(receivedAcks,0,'updated Go host sends without relay ACKs');
} finally {
  session.disconnect();
}
