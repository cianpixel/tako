import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { transpile } from './helpers/transpile.mjs';

const source = readFileSync(new URL('../../../packages/remote/src/p2pSession.ts', import.meta.url), 'utf8');
const poolOutput = transpile(readFileSync(new URL('../../hub/src/hubConnections.ts', import.meta.url), 'utf8'), { format: 'cjs' }).outputText;
const { outputText } = transpile(source, { format: 'cjs' });
const settingsSource=transpile(readFileSync(new URL('../../../packages/remote/src/relaySettings.ts',import.meta.url),'utf8'),{ format: 'esm' }).outputText;
const relaySettings=await import(`data:text/javascript;base64,${Buffer.from(settingsSource).toString('base64')}`);
const host = { id: 'pc-a', name: 'PC A', online: true };
const origin = 'https://hub.example';

function fixture({headless=false,healthReplies=true,qrCredentials=[],serviceWorker=true,workerVersion=2,workerLoaderVersion=3,workerController=true,workerRegistrationError,workerResponds=true,workerClaimWorks=false,network={type:'cellular',effectiveType:'4g'},offerPromise}={}) {
  let now = 0, timerId = 0;
  const timers = new Map(), intervals = new Map(), storage = new Map();
  const sockets = [], peers = [];
  const window = new EventTarget();
  const document = new EventTarget();
  document.visibilityState = 'visible';
  document.querySelector = () => ({ getAttribute: () => 'same-build' });
  window.isSecureContext = serviceWorker;
  const cachedHTML=new Map();
  const worker=new EventTarget();
  const workerClient={postMessage(message,ports){if(workerResponds&&message.type==='TAKO_SW_HELLO')ports[0].postMessage({version:workerVersion,loader_version:workerLoaderVersion});}};
  worker.register=async()=>{if(workerRegistrationError)throw Error(workerRegistrationError);return {active:{state:'activated',postMessage(message){if(workerClaimWorks&&message.type==='TAKO_SW_CLAIM'){worker.controller=workerClient;worker.dispatchEvent(new Event('controllerchange'));}}}};};
  worker.controller=workerController?workerClient:null;
  const cache={put:async(key,value)=>cachedHTML.set(key,value),match:async key=>cachedHTML.get(key)};
  window.parent = window;
  window.location = { origin };
  window.setTimeout = (fn, delay) => { timers.set(++timerId, { fn, at: now + delay }); return timerId; };
  window.clearTimeout = id => timers.delete(id);
  window.setInterval = fn => { intervals.set(++timerId, fn); return timerId; };
  class DC {
    readyState = 'connecting';
    sent = [];
    send(value) { if (this.readyState !== 'open') throw new Error('closed'); this.sent.push(value);const frame=JSON.parse(value);if(healthReplies&&!this.blackhole&&frame.path==='/api/v1/health')queueMicrotask(()=>this.respond(frame.seq,{status:'ok'})); }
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
    constructor(config) { this.config = config; peers.push(this); }
    createDataChannel(label) { const dc = new DC(); dc.label = label; this.channels.push(dc); return dc; }
    async createOffer() { return offerPromise ?? { sdp: 'offer' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    async addIceCandidate() {}
    async getStats() { return new Map(); }
    close() { this.connectionState = 'closed'; this.onconnectionstatechange?.(); }
  }
  const hubStore = {
    normalizeOrigin: value => value,
    getSavedHubSessionToken: () => 'test-session',
    loadSavedQRCredentials: () => qrCredentials,
  };
  const relays = [];
  let directReady;
  let directCancelled=false;
  const directModule={createDirectAttempt:async (_host,_session,_key,_policy,onReady)=>{
    directReady=onReady;return {offer:{type:'route.offer'},accept:async()=>{},cancel:()=>directCancelled=true};
  }};
  const openDirect=(kind='lan')=>{const rpc=new DC();rpc.readyState='open';const connection={rpc,transport:{close(){}},socket:{close(){}},kind};directReady(connection);return connection;};
  const relayModule = {
    relaySocketSender: socket => frame => socket.send(JSON.stringify(frame)),
    createRelayHandshake: async () => ({offer:{type:'relay.offer',public_key:'test-key',nonce:'test-nonce'},accept:async()=>({})}),
    RelayTransport: class {
      channels=[];
      constructor(){relays.push(this);}
      createChannel(label){const dc=new DC();dc.label=label;this.channels.push(dc);return dc;}
      close(){for(const dc of this.channels)dc.close();}
      receive(){}
    },
  };
  const context = vm.createContext({
    MessageChannel: class {
      constructor(){this.port1={close(){},onmessage:null};this.port2={close(){},postMessage:value=>queueMicrotask(()=>this.port1.onmessage?.({data:value}))};}
    },
    navigator: {serviceWorker:worker,connection:network}, caches:{open:async()=>cache},
    exports: {}, require: name => name === './directRoutes' ? directModule : name === './relayTransport' ? relayModule : name === './relaySettings' ? relaySettings : hubStore, window, document,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    WebSocket: WS, RTCPeerConnection: PC, Event, MessageEvent, CloseEvent: class extends Event {},
    Request, Response, ReadableStream, AbortController, AbortSignal, DOMException,
    ArrayBuffer, Uint8Array, DataView, TextEncoder, URL, URLSearchParams, Map, Blob,
    btoa, atob, console,
    Date: class extends Date { static now() { return now; } },
  });
  vm.runInContext(outputText, context);
  const session = headless ? new context.exports.P2PSessionController(true) : context.exports.p2pSession;
  const flush = async () => { for (let i = 0; i < 32; i++) await Promise.resolve(); };
  const tick = async delay => {
    const end = now + delay;
    for (;;) {
      const entry = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      timers.delete(entry[0]); now = entry[1].at; entry[1].fn(); await flush();
    }
    now = end; await flush();
  };
  const establish = async (promise, ready = {}) => {
    await sockets.at(-1).deliver({ type: 'signal.ready', ice_servers: [], ...ready });
    const peer = peers.at(-1), rpc = peer.channels[0];
    peer.connectionState = 'connected';
    const opened = rpc.open();
    await flush();
    const req = rpc.sent.map(s => JSON.parse(s)).find(s => s.path === '/api/v1/ui-bundle/manifest');
    if (!headless) {
      assert.ok(req, 'UI manifest must be requested over the live P2P transport');
      rpc.respond(req.seq, { build_id: 'same-build', index_html: '<html></html>', startup_assets: { 'assets/main.js': 2048000, 'assets/main.css': 120000 } });
    } else assert.equal(req,undefined,'catalog connections do not load PC UI');
    await opened;
    if (promise) await promise;
    return { peer, rpc };
  };
  const installPool = () => {
    const exports = {};
    const run = vm.runInContext('(function(exports,require){' + poolOutput + '\n})', context);
    run(exports, name => name.includes('p2pSession') ? context.exports : hubStore);
    return exports;
  };
  return { session, sockets, peers, relays, timers, storage, document, window, tick, establish, flush, openDirect, cachedHTML, installPool };
}

async function warmCatalog(f,pool,computer=host) {
 const pending=pool.connectedComputer(origin,computer);
 await f.sockets.at(-1).deliver({type:'signal.ready',session_id:'prepared',routes_supported:true,relay_supported:true});
 const peer=f.peers.at(-1),rpc=peer.channels[0];
 await rpc.open();await pending;
 return {peer,rpc,client:pool.preparedComputer(origin,computer).client};
}

test('Feed and workspace share one verified transport and keep separate RPC/channel lifetimes',async()=>{
 const f=fixture(),pool=f.installPool();
 const {rpc,peer,client}=await warmCatalog(f,pool);
 assert.equal(f.cachedHTML.size,0,'background connection must not load workspace UI');
 assert.equal(f.storage.has('tako_p2p_last_host_v1'),false,'background connection must not select a workspace');
 const opening=f.session.connect(origin,host);await f.flush();
 const manifest=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 assert.ok(manifest,'workspace manifest must use the existing Feed RPC channel');
 rpc.respond(manifest.seq,{build_id:'same-build',index_html:'<html></html>'});await opening;
 assert.equal(f.sockets.length,1);assert.equal(f.peers.length,1);
 assert.equal(client.getState().hostUiUrl,undefined,'catalog remains headless');
 const feedChannel=client.createRawDataChannel('feed-events');
 const terminal=f.session.createRawDataChannel('workspace-terminal');
 let feedFinished=false,workspaceStopped=false;
 client.rawRPC('GET','/feed',{},new Uint8Array(),{onHead(){},onChunk(){},onEnd(){feedFinished=true},onError(){throw Error('workspace exit cancelled Feed')}});
 f.session.rawRPC('GET','/workspace',{},new Uint8Array(),{onHead(){},onChunk(){},onEnd(){},onError(){workspaceStopped=true}});
 const feed=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/feed');
 f.session.disconnect();
 assert.equal(workspaceStopped,true);assert.equal(terminal.readyState,'closed');
 assert.notEqual(feedChannel.readyState,'closed');assert.equal(rpc.readyState,'open');assert.notEqual(peer.connectionState,'closed');
 rpc.respond(feed.seq,{ok:true});assert.equal(feedFinished,true);
 assert.equal(client.isActive(),true,'returning to Feed must retain the authenticated connection');
 pool.releaseComputer(origin,host.id);
});

test('pool deduplicates stale health probes and recovers a silent socket before promotion',async()=>{
 const f=fixture(),pool=f.installPool();const {rpc,client}=await warmCatalog(f,pool);
 await f.tick(6000);
 await Promise.all([pool.connectedComputer(origin,host),pool.connectedComputer(origin,host),pool.connectedComputer(origin,host)]);
 assert.equal(rpc.sent.map(JSON.parse).filter(frame=>frame.path==='/api/v1/health').length,2,'one initial health probe and one shared freshness check');
 assert.equal(f.sockets.length,1);
 await f.tick(6000);rpc.blackhole=true;
 const pending=pool.connectedComputer(origin,host);await f.flush();await f.tick(4000);
 assert.equal(f.sockets.length,2,'silent prepared connection must recover instead of being promoted as ready');
 await f.sockets.at(-1).deliver({type:'signal.ready',session_id:'recovered',relay_supported:true});
 await f.peers.at(-1).channels[0].open();
 assert.equal(await pending,client);assert.equal(client.isActive(),true);
 pool.releaseComputer(origin,host.id);
});

test('a shared workspace follows one transport recovery without another ICE negotiation',async()=>{
 const f=fixture(),pool=f.installPool();const {peer,rpc}=await warmCatalog(f,pool);
 const opening=f.session.connect(origin,host);await f.flush();
 rpc.respond(rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest').seq,{build_id:'same-build',index_html:'<html></html>'});await opening;
 const previousUI=f.session.getState().hostUiUrl;
 peer.connectionState='failed';peer.onconnectionstatechange();
 assert.equal(f.session.getState().phase,'reconnecting');assert.equal(f.session.getState().hostUiUrl,previousUI);
 await f.tick(250);assert.equal(f.sockets.length,2);
 await f.sockets.at(-1).deliver({type:'signal.ready',session_id:'recovered',relay_supported:true});
 const next=f.peers.at(-1).channels[0];await next.open();await f.flush();
 next.respond(next.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest').seq,{build_id:'same-build',index_html:'<html></html>'});await f.flush();
 assert.equal(f.session.getState().phase,'connected');assert.equal(f.sockets.length,2);assert.equal(f.peers.length,2);
 assert.equal(f.session.getState().hostUiUrl,previousUI,'stable build must keep the mounted workspace');
 pool.releaseComputer(origin,host.id);assert.equal(f.session.getState().phase,'idle');
});

test('a provider cannot attach the wrong PC to the workspace',async()=>{
 const f=fixture(),pool=f.installPool();const {client,rpc}=await warmCatalog(f,pool,{...host,id:'other-pc'});
 f.session.setConnectionProvider(async()=>client);
 await assert.rejects(f.session.connect(origin,host),/does not match/);
 assert.equal(rpc.sent.map(JSON.parse).filter(frame=>frame.path==='/api/v1/ui-bundle/manifest').length,0);
 assert.equal(client.isActive(),true,'identity rejection must not destroy another PC catalog');
 pool.releaseComputer(origin,'other-pc');
});

test('concurrent Feed reads and a relay workspace share a single encrypted handshake',async()=>{
 const f=fixture(),pool=f.installPool();
 const reads=[pool.connectedComputer(origin,host),pool.connectedComputer(origin,host),pool.connectedComputer(origin,host)];
 assert.equal(f.sockets.length,1,'parallel catalog requests must share preparation');
 await f.sockets[0].deliver({type:'signal.ready',session_id:'prepared-relay',routes_supported:true,relay_supported:true});
 await f.tick(800);await f.sockets[0].deliver({type:'relay.answer'});
 const rpc=f.relays[0].channels[0];await rpc.open();await Promise.all(reads);
 const opening=f.session.connect(origin,host);await f.flush();
 const manifest=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 rpc.respond(manifest.seq,{build_id:'same-build',index_html:'<html></html>'});await opening;
 assert.equal(f.session.getState().routeMode,'hub');assert.equal(f.sockets.length,1);assert.equal(f.relays.length,1);
 assert.equal(f.sockets[0].sent.map(JSON.parse).filter(frame=>frame.type==='relay.offer').length,1);
 pool.releaseComputer(origin,host.id);
});

test('blocked direct connection falls back automatically, and relay recovery keeps the same PC', async () => {
  const f=fixture();const connecting=f.session.connect(origin,host);const ws=f.sockets[0];
  await ws.deliver({type:'signal.ready',session_id:'relay-test',relay_supported:true,ice_servers:[]});
  await f.tick(799);
  assert.equal(ws.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,0);
  await f.tick(1);
  assert.equal(f.session.getState().phase,'relaying');assert.equal(f.peers[0].connectionState,'closed');
  assert.equal(ws.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,1);
  await ws.deliver({type:'relay.answer',public_key:'answer',signature:'signature'});
  const rpc=f.relays[0].channels[0],opened=rpc.open();await f.flush();
  const request=rpc.sent.map(JSON.parse).find(x=>x.path==='/api/v1/ui-bundle/manifest');
  rpc.respond(request.seq,{build_id:'same-build',index_html:'<html></html>',startup_assets:{'assets/main.js':2048000}});await opened;await f.flush();await connecting;
  assert.equal(f.session.getState().hostUIAssets?.['assets/main.js'],2048000,'relay connection must publish manifest totals to the loader');
  assert.equal(f.session.getState().routeMode,'hub');assert.equal(ws.readyState,1);assert.ok(f.session.isActive());
  ws.close();assert.equal(f.session.getState().phase,'reconnecting');assert.equal(f.session.getState().host.id,host.id);
  await f.tick(250);const retry=f.sockets.at(-1);
  await retry.deliver({type:'signal.ready',session_id:'next',routes_supported:true,relay_supported:true,ice_servers:[]});
  await f.flush();assert.equal(f.peers.length,1,'relay recovery should not wait on blocked UDP again');
  assert.equal(retry.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,1);
  f.session.disconnect();await f.flush();
});

test('direct success cancels relay fallback and closes signaling', async () => {
 const f=fixture();const connecting=f.session.connect(origin,host);
 await f.establish(connecting,{relay_supported:true,session_id:'direct-test'});await f.tick(6000);
 assert.equal(f.relays.length,0);assert.equal(f.session.getState().routeMode,'direct');assert.equal(f.sockets[0].readyState,3);
 f.session.disconnect();
});

test('explicit P2P failure skips the LAN grace period and starts relay immediately',async()=>{
 const f=fixture();const connecting=f.session.connect(origin,host);const cancelled=assert.rejects(connecting,/cancelled/);
 await f.sockets[0].deliver({type:'signal.ready',session_id:'fast-fail',routes_supported:true,relay_supported:true});
 f.peers[0].connectionState='failed';f.peers[0].onconnectionstatechange();await f.flush();
 assert.equal(f.sockets[0].sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,1);
 assert.equal(f.session.getState().phase,'relaying');f.session.disconnect();await cancelled;
});

test('a delayed ICE offer cannot break relay after the fast fallback deadline',async()=>{
 let rejectOffer;
 const offerPromise=new Promise((_,reject)=>rejectOffer=reject);
 const f=fixture({offerPromise});const connecting=f.session.connect(origin,host);const cancelled=assert.rejects(connecting,/cancelled/);
 const ready=f.sockets[0].deliver({type:'signal.ready',session_id:'slow-offer',routes_supported:true,relay_supported:true});
 await f.flush();await f.tick(800);
 assert.equal(f.session.getState().phase,'relaying');
 rejectOffer(new Error('peer closed during createOffer'));await ready;
 assert.equal(f.session.getState().phase,'relaying','obsolete ICE promise must not kill the relay');
 assert.equal(f.sockets[0].readyState,1);
 f.session.disconnect();await cancelled;
});

test('relay preference survives a failed recovery and is reset by a network change',async()=>{
 const network={type:'cellular',effectiveType:'4g'};
 const f=fixture({headless:true,network});
 const connected=f.session.connect(origin,host);
 await f.sockets[0].deliver({type:'signal.ready',session_id:'first',routes_supported:true,relay_supported:true});
 await f.tick(800);await f.sockets[0].deliver({type:'relay.answer'});
 await f.relays[0].channels[0].open();await connected;
 f.sockets[0].close();await f.tick(250);
 const recovery=f.sockets.at(-1);
 await recovery.deliver({type:'signal.ready',session_id:'retry',routes_supported:true,relay_supported:true});await f.flush();
 assert.equal(recovery.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,1);
 assert.equal(f.peers.length,1,'known relay session must not restart ICE');
 recovery.onerror();await f.flush();await f.tick(5000);
 const retry=f.sockets.at(-1);
 await retry.deliver({type:'signal.ready',session_id:'retry-again',routes_supported:true,relay_supported:true});await f.flush();
 assert.equal(retry.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,1,'failed recovery must retain last verified route');
 f.session.disconnect();
 network.type='wifi';
 const next=f.session.connect(origin,host);const cancelled=assert.rejects(next,/cancelled/);
 const changed=f.sockets.at(-1);
 await changed.deliver({type:'signal.ready',session_id:'wifi',routes_supported:true,relay_supported:true});await f.flush();
 assert.equal(changed.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,0,'a changed network should get a fresh direct trial');
 assert.equal(f.peers.length,2);
 f.session.disconnect();await cancelled;await f.tick(800);
 assert.equal(changed.sent.map(JSON.parse).filter(x=>x.type==='relay.offer').length,0,'disconnect cancels the fallback timer');
});

test('Hub policy disables relay; obsolete long waits cannot delay fast fallback', async () => {
 for(const enabled of [false,true]){
  const f=fixture();const connecting=f.session.connect(origin,host);const cancelled=assert.rejects(connecting,/cancelled/);
  await f.sockets[0].deliver({type:'signal.ready',session_id:'policy',relay_supported:true,relay_settings:{enabled,p2p_timeout_ms:30000,queue_limit_mib:4}});
  await f.tick(enabled?799:6000);
  assert.equal(f.relays.length,0);assert.ok(!f.sockets[0].sent.map(JSON.parse).some(x=>x.type==='relay.offer'));
  if(enabled){await f.tick(1);assert.equal(f.session.getState().phase,'relaying');}
  f.session.disconnect();await cancelled;
 }
});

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
  const {rpc}=await f.establish(f.session.connect(origin, host));rpc.blackhole=true;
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

test('missing UI manifest fails instead of declaring an unresponsive PC connected', async () => {
  const f=fixture();const connection=f.session.connect(origin,host);const rejected=assert.rejects(connection,/could not reach PC API/);
  await f.sockets.at(-1).deliver({type:'signal.ready',ice_servers:[]});const opened=f.peers.at(-1).channels[0].open();await f.flush();
  await f.tick(10000);await opened;await rejected;
  assert.equal(f.session.getState().phase,'failed');assert.equal(f.session.pendingRPC.size,0);
});

test('open channel without a working PC API never becomes connected',async()=>{
 const f=fixture({healthReplies:false}),states=[];f.session.subscribe(s=>states.push(s.phase));
 const connection=f.session.connect(origin,host);const rejected=assert.rejects(connection,/could not reach PC API/);
 await f.sockets[0].deliver({type:'signal.ready',ice_servers:[]});const opened=f.peers[0].channels[0].open();await f.flush();await f.tick(5000);await opened;await rejected;
 assert.ok(!states.includes('connected'));assert.equal(f.session.getState().phase,'failed');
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

test('connection setup ignores obsolete ICE settings and never waits for TURN route statistics', {timeout: 2000}, async () => {
  const f = fixture();
  f.storage.set('tako_p2p_client_ice_v1', JSON.stringify([{urls:['turn:obsolete.example:3478']} ]));
  const connection = f.session.connect(origin, host);
  await f.sockets.at(-1).deliver({ type: 'signal.ready', ice_servers: [{urls:['stun:obsolete.example:3478']}] });
  const peer = f.peers.at(-1);
  assert.equal(peer.config.iceServers.length, 0);
  peer.getStats = () => new Promise(() => {});
  await f.establish(connection);
  assert.equal(f.session.getState().phase, 'connected');
  f.session.disconnect();
});


test('a paired Hub host selects LAN and recovers onto Tailscale without changing host identity', async () => {
 const f=fixture();const connecting=f.session.connect(origin,host);
 await f.sockets[0].deliver({type:'signal.ready',session_id:'unified',routes_supported:true,relay_supported:true});await f.flush();
 assert.equal(f.sockets[0].sent.map(JSON.parse).filter(frame=>frame.type==='route.offer').length,1);
 const first=f.openDirect('lan');await f.flush();
 const manifest=first.rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 first.rpc.respond(manifest.seq,{build_id:'same-build',index_html:'<html></html>'});await connecting;
 assert.equal(f.session.getState().routeMode,'lan');assert.equal(f.sockets[0].readyState,1,'Hub authorization lease stays connected');
 assert.equal(f.peers[0].connectionState,'closed','losing WebRTC transport is closed');
 first.onLost();await f.tick(0);const retry=f.sockets.at(-1);
 await retry.deliver({type:'signal.ready',session_id:'mobility',routes_supported:true,relay_supported:true});await f.flush();
 const next=f.openDirect('tailscale');await f.flush();const nextManifest=next.rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 next.rpc.respond(nextManifest.seq,{build_id:'same-build',index_html:'<html></html>'});await f.flush();
 assert.equal(f.session.getState().phase,'connected');assert.equal(f.session.getState().routeMode,'tailscale');assert.equal(f.session.getState().host.id,host.id);
 f.session.disconnect();
});


test('all routes reject a Hub host key that differs from the saved paired identity',async()=>{
 const f=fixture({qrCredentials:[{hostId:host.id,resumeToken:'paired',publicKey:'pinned-key'}]});
 await assert.rejects(f.session.connect(origin,{...host,public_key:'different-key'}),/identity changed/);
 assert.equal(f.sockets.length,0,'no route is contacted with a changed identity');
 assert.equal(f.session.getState().phase,'failed');f.session.disconnect();
});


test('matching local build still loads the selected PC interface into its own namespace',async()=>{
 const f=fixture();await f.establish(f.session.connect(origin,host));
 const state=f.session.getState();
 assert.match(state.hostUiUrl,/^\/__tako_host_ui\/[^/]+\/pc-a\/same-build\/index.html$/);
 assert.ok(f.cachedHTML.has(state.hostUiUrl));
 assert.equal(state.hostUIAssets?.['assets/main.js'],2048000,'connection must preserve startup asset sizes from the PC manifest');
 assert.equal(Object.values(state.hostUIAssets).reduce((sum,size)=>sum+size,0),2168000);
 f.session.disconnect();
});

test('a Hub without a secure Service Worker fails instead of using a bundled workspace',async()=>{
 const f=fixture({serviceWorker:false});
 const connection=f.session.connect(origin,host);const rejected=assert.rejects(connection,/Open the Hub over HTTPS/);
 await f.sockets[0].deliver({type:'signal.ready'});const rpc=f.peers[0].channels[0],opened=rpc.open();await f.flush();
 const request=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 rpc.respond(request.seq,{build_id:'same-build',index_html:'<html></html>'});await opened;await rejected;
 assert.equal(f.session.getState().phase,'failed');assert.equal(f.cachedHTML.size,0);
});

test('incomplete PC UI metadata cannot become a connected workspace',async()=>{
 const f=fixture();const connection=f.session.connect(origin,host);const rejected=assert.rejects(connection,/manifest is incomplete/);
 await f.sockets[0].deliver({type:'signal.ready'});const rpc=f.peers[0].channels[0],opened=rpc.open();await f.flush();
 const request=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 rpc.respond(request.seq,{build_id:'same-build'});await opened;await rejected;
 assert.equal(f.session.getState().phase,'failed');
});

test('an obsolete Service Worker cannot enable the PC UI loader',async()=>{
 const f=fixture({workerLoaderVersion:2});const connection=f.session.connect(origin,host);
 const rejected=assert.rejects(connection,/Service Worker is out of date/);
 await f.sockets[0].deliver({type:'signal.ready'});const rpc=f.peers[0].channels[0],opened=rpc.open();await f.flush();
 const request=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 rpc.respond(request.seq,{build_id:'same-build',index_html:'<html></html>'});await f.flush();await f.tick(5000);await opened;await rejected;
 assert.equal(f.cachedHTML.size,0);
});

for (const [name, options, message, timeout] of [
 ['registration blocked', {workerRegistrationError:'Service Worker registration is disabled'}, /Could not register.*registration is disabled/, false],
 ['uncontrolled tab', {workerController:false}, /not controlling this tab.*Bypass for network/, true],
 ['unresponsive controller', {workerResponds:false}, /Service Worker did not respond/, true],
]) test(`PC UI reports the actual Service Worker failure: ${name}`, async()=>{
 const f=fixture(options);const connection=f.session.connect(origin,host);
 const rejected=assert.rejects(connection,message);
 await f.sockets[0].deliver({type:'signal.ready'});const rpc=f.peers[0].channels[0],opened=rpc.open();await f.flush();
 const request=rpc.sent.map(JSON.parse).find(frame=>frame.path==='/api/v1/ui-bundle/manifest');
 rpc.respond(request.seq,{build_id:'same-build',index_html:'<html></html>'});await f.flush();
 if(timeout)await f.tick(5000);
 await opened;await rejected;
 assert.equal(f.cachedHTML.size,0);
});

test('activated worker reclaims an uncontrolled Hub tab before loading the PC UI', async()=>{
 const f=fixture({workerController:false,workerClaimWorks:true});
 await f.establish(f.session.connect(origin,host));
 assert.equal(f.session.getState().phase,'connected');
 assert.ok(f.cachedHTML.has(f.session.getState().hostUiUrl));
 f.session.disconnect();
});

test('headless catalog connection preserves last workspace and never mounts PC UI',async()=>{
 const f=fixture({headless:true});
 f.storage.set('tako_p2p_last_host_v1','saved-workspace');
 await f.establish(f.session.connect(origin,host));
 assert.equal(f.session.getState().phase,'connected');
 assert.equal(f.session.getState().hostUiUrl,undefined);
 assert.equal(f.cachedHTML.size,0);
 assert.equal(f.storage.get('tako_p2p_last_host_v1'),'saved-workspace');
 f.session.disconnect();
 assert.equal(f.storage.get('tako_p2p_last_host_v1'),'saved-workspace');
});
