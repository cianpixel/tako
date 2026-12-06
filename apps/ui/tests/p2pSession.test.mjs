import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/p2p/p2pSession.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const host = { id: 'pc-a', name: 'PC A', online: true };
const origin = 'https://hub.example';

function fixture() {
  let now = 0, timerId = 0;
  const timers = new Map(), intervals = new Map(), storage = new Map();
  const sockets = [], peers = [];
  const window = new EventTarget();
  const document = new EventTarget();
  document.visibilityState = 'visible';
  document.querySelector = () => ({ getAttribute: () => 'same-build' });
  window.parent = window;
  window.location = { origin };
  window.setTimeout = (fn, delay) => { timers.set(++timerId, { fn, at: now + delay }); return timerId; };
  window.clearTimeout = id => timers.delete(id);
  window.setInterval = fn => { intervals.set(++timerId, fn); return timerId; };
  class DC {
    readyState = 'connecting';
    sent = [];
    send(value) { if (this.readyState !== 'open') throw new Error('closed'); this.sent.push(value); }
    close() { this.readyState = 'closed'; this.onclose?.(new Event('close')); }
    open() { this.readyState = 'open'; return this.onopen?.(new Event('open')); }
    frame(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
    respond(seq, payload) {
      this.frame({ t: 'res_head', seq, status: 200, headers: {} });
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      const frame = new Uint8Array(5 + bytes.length);
      frame[0] = 0x10;
      new DataView(frame.buffer).setUint32(1, seq, false);
      frame.set(bytes, 5);
      this.onmessage?.({ data: frame.buffer });
      this.frame({ t: 'res_end', seq });
    }
  }
  class WS {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    send(value) { this.sent.push(value); }
    close() { this.readyState = 3; this.onclose?.({ reason: 'closed' }); }
    deliver(value) { return this.onmessage?.({ data: JSON.stringify(value) }); }
  }
  class PC {
    connectionState = 'connecting';
    channels = [];
    constructor() { peers.push(this); }
    createDataChannel(label) { const dc = new DC(); dc.label = label; this.channels.push(dc); return dc; }
    async createOffer() { return { sdp: 'offer' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    async addIceCandidate() {}
    async getStats() { return new Map(); }
    close() { this.connectionState = 'closed'; this.onconnectionstatechange?.(); }
  }
  const hubStore = {
    normalizeOrigin: value => value,
    getSavedHubSessionToken: () => 'test-session',
    loadClientCustomICEServers: () => [],
    loadSavedQRCredentials: () => [],
  };
  const context = vm.createContext({
    exports: {}, require: () => hubStore, window, document,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    WebSocket: WS, RTCPeerConnection: PC, Event, MessageEvent, CloseEvent: class extends Event {},
    Request, Response, ReadableStream, AbortController, AbortSignal, DOMException,
    ArrayBuffer, Uint8Array, DataView, TextEncoder, URL, URLSearchParams, Map, Blob,
    btoa, atob, console,
  });
  vm.runInContext(outputText, context);
  const session = context.exports.p2pSession;
  const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
  const tick = async delay => {
    const end = now + delay;
    for (;;) {
      const entry = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      timers.delete(entry[0]); now = entry[1].at; entry[1].fn(); await flush();
    }
    now = end; await flush();
  };
  const establish = async (promise) => {
    await sockets.at(-1).deliver({ type: 'signal.ready', ice_servers: [] });
    const peer = peers.at(-1), rpc = peer.channels[0];
    peer.connectionState = 'connected';
    const opened = rpc.open();
    await flush();
    const req = rpc.sent.map(s => JSON.parse(s)).find(s => s.path === '/api/v1/ui-bundle/manifest');
    assert.ok(req, 'UI manifest must be requested over the live P2P transport');
    rpc.respond(req.seq, { build_id: 'same-build', index_html: '<html></html>' });
    await opened;
    if (promise) await promise;
    return { peer, rpc };
  };
  return { session, sockets, peers, timers, storage, document, window, tick, establish, flush };
}

test('failed peer reconnects to the same PC without returning to idle; explicit disconnect cancels retries', async () => {
  const f = fixture(), states = [];
  f.session.subscribe(s => states.push(s.phase));
  const { peer } = await f.establish(f.session.connect(origin, host));
  states.length = 0;
  peer.connectionState = 'failed'; peer.onconnectionstatechange();
  assert.equal(f.session.getState().phase, 'reconnecting');
  assert.equal(f.session.getState().host.id, host.id);
  assert.ok(!states.includes('idle'));
  await f.tick(1500);
  assert.equal(f.sockets.length, 2);
  await f.establish();
  assert.equal(f.session.getState().phase, 'connected');
  f.peers.at(-1).connectionState = 'failed'; f.peers.at(-1).onconnectionstatechange();
  f.session.disconnect();
  await f.tick(30_000);
  assert.equal(f.sockets.length, 2);
  assert.equal(f.session.getState().phase, 'idle');
});

test('foreground detects a silent black hole even while WebRTC reports connected', async () => {
  const f = fixture();
  await f.establish(f.session.connect(origin, host));
  f.document.dispatchEvent(new Event('visibilitychange'));
  await f.flush();
  await f.tick(4000);
  assert.equal(f.session.getState().phase, 'reconnecting');
  assert.equal(f.sockets.length, 2);
  await f.establish();
  assert.equal(f.session.getState().phase, 'connected');
});

test('recovery failures retry, but backgrounding defers retry until foreground', async () => {
  const f = fixture();
  const { peer } = await f.establish(f.session.connect(origin, host));
  peer.connectionState = 'failed'; peer.onconnectionstatechange();
  await f.tick(1500);
  f.sockets.at(-1).onerror();
  await f.flush();
  await f.tick(5000);
  assert.equal(f.sockets.length, 3);
  await f.establish();
  f.document.visibilityState = 'hidden';
  f.peers.at(-1).connectionState = 'failed'; f.peers.at(-1).onconnectionstatechange();
  await f.tick(30_000);
  assert.equal(f.sockets.length, 3);
  f.document.visibilityState = 'visible';
  f.document.dispatchEvent(new Event('visibilitychange'));
  await f.tick(0);
  assert.equal(f.sockets.length, 4);
});

test('superseded connection cannot overwrite or disconnect the selected PC', async () => {
  const f = fixture();
  const first = f.session.connect(origin, host);
  const rejected = assert.rejects(first, /cancelled/);
  const oldMessage = f.sockets[0].onmessage;
  const second = f.session.connect(origin, { ...host, id: 'pc-b' });
  await rejected;
  await oldMessage({ data: JSON.stringify({ type: 'signal.error', error: 'late failure' }) });
  await f.establish(second);
  await f.tick(15_000);
  assert.equal(f.session.getState().host.id, 'pc-b');
  assert.equal(f.session.getState().phase, 'connected');
});

test('reload restores the last PC; switching back to the PC list clears restoration', async () => {
  const f = fixture();
  await f.establish(f.session.connect(origin, host));
  const saved = f.storage.get('tako_p2p_last_host_v1');
  const reloaded = fixture();
  reloaded.storage.set('tako_p2p_last_host_v1', saved);
  reloaded.session.restoreSavedHost();
  assert.equal(reloaded.session.getState().host.id, host.id);
  assert.equal(reloaded.sockets.length, 1);
  await reloaded.establish();
  reloaded.session.disconnect();
  reloaded.session.restoreSavedHost();
  assert.equal(reloaded.sockets.length, 1);
});

test('RPC without response headers times out and releases the request', async () => {
  const f = fixture();
  await f.establish(f.session.connect(origin, host));
  const request = f.session.fetchOverP2P('/api/v1/terminals');
  const rejected = assert.rejects(request, /timed out/);
  await f.flush();
  await f.tick(120_000);
  await rejected;
  assert.equal(f.session.pendingRPC.size, 0);
});

test('stuck terminal data channels close with one close event so clients can retry', async () => {
  const f = fixture();
  await f.establish(f.session.connect(origin, host));
  const ws = f.session.openRealtimeSocket('/api/v1/terminals/t1/stream');
  let closes = 0;
  ws.onclose = () => closes++;
  await f.tick(10_000);
  assert.equal(ws.readyState, 3);
  assert.equal(closes, 1);
  ws.close();
  assert.equal(closes, 1);
});

test('missing UI manifest does not leave the connection stuck syncing forever', async () => {
  const f = fixture();
  const connection = f.session.connect(origin, host);
  await f.sockets.at(-1).deliver({ type: 'signal.ready', ice_servers: [] });
  const opened = f.peers.at(-1).channels[0].open();
  await f.flush();
  assert.equal(f.session.getState().phase, 'syncing-ui');
  await f.tick(10_000);
  await opened;
  await connection;
  assert.equal(f.session.getState().phase, 'connected');
  assert.equal(f.session.pendingRPC.size, 0);
});

test('a late UI manifest from a cancelled connection cannot select the old PC', async () => {
  const f = fixture();
  const connection = f.session.connect(origin, host);
  const rejected = assert.rejects(connection, /cancelled/);
  await f.sockets.at(-1).deliver({ type: 'signal.ready', ice_servers: [] });
  const opened = f.peers.at(-1).channels[0].open();
  await f.flush();
  const second = f.session.connect(origin, { ...host, id: 'pc-b' });
  await rejected;
  await opened;
  await f.establish(second);
  assert.equal(f.session.getState().host.id, 'pc-b');
});

test('foreground checks do not cancel an ongoing recovery negotiation', async () => {
  const f = fixture();
  const { peer } = await f.establish(f.session.connect(origin, host));
  peer.connectionState = 'failed'; peer.onconnectionstatechange();
  await f.tick(1500);
  f.document.dispatchEvent(new Event('visibilitychange'));
  await f.tick(0);
  assert.equal(f.sockets.length, 2);
  assert.equal(f.sockets[1].readyState, 1);
  await f.establish();
});

test('API calls during recovery never fall through to the Hub HTTP endpoints', async () => {
  const f = fixture();
  const { peer } = await f.establish(f.session.connect(origin, host));
  peer.connectionState = 'failed'; peer.onconnectionstatechange();
  // No window.fetch exists in this fixture: accidentally falling through fails this assertion.
  await assert.rejects(f.session.fetchOverP2P('/api/v1/terminals'), /DataChannel is not open/);
  assert.throws(() => f.session.openRealtimeSocket('/api/v1/events'), /recovering/);
});

test('initialization watchdog also handles stalled WebRTC stats after the channel opens', async () => {
  const f = fixture();
  const connection = f.session.connect(origin, host);
  const rejected = assert.rejects(connection, /cancelled/);
  await f.sockets.at(-1).deliver({ type: 'signal.ready', ice_servers: [] });
  f.peers.at(-1).getStats = () => new Promise(() => {});
  void f.peers.at(-1).channels[0].open();
  await f.tick(15_000);
  await rejected;
  assert.equal(f.session.getState().phase, 'reconnecting');
  assert.equal(f.sockets.length, 2);
  await f.establish();
  assert.equal(f.session.getState().phase, 'connected');
});
