import { createDirectAttempt } from './directRoutes';
import { normalizeRelaySettings, DEFAULT_RELAY_SETTINGS } from './relaySettings';
import { createRelayHandshake, relaySocketSender, RelayTransport } from './relayTransport';
import {
  getSavedHubSessionToken,
  loadSavedQRCredentials,
  normalizeOrigin,
  type HubHostInfo,
} from './hubStore';

const RPC_CHUNK_MAGIC = 0x10;
const UPLOAD_SLICE_BYTES = 48 * 1024;
const LAST_HOST_KEY = 'tako_p2p_last_host_v1';
const DIRECT_CONNECT_TRIAL_MS = 800;

export type P2PRouteMode = 'direct' | 'hub' | 'lan' | 'tailscale';

export type P2PConnectPhase =
  | 'idle'
  | 'signaling'
  | 'punching'
  | 'relaying'
  | 'syncing-ui'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export interface ActiveP2PHostState {
  phase: P2PConnectPhase;
  hubOrigin: string;
  host: HubHostInfo | null;
  routeMode: P2PRouteMode;
  hostBuildId?: string;
  hostUiUrl?: string;
  hostUIAssets?: Record<string, number>;
  error?: string;
}

interface RawRPCCallbacks {
  onHead: (status: number, headers: Record<string, string>) => void;
  onChunk: (chunk: Uint8Array) => void;
  onEnd: () => void;
  onError: (message: string) => void;
}

export interface ParentP2PBridge {
  isActive: () => boolean;
  getState: () => ActiveP2PHostState;
  subscribe: (listener: (state: ActiveP2PHostState) => void) => () => void;
  disconnect: () => void;
  rawRPC: (
    method: string,
    path: string,
    headers: Record<string, string>,
    bodyBytes: Uint8Array,
    cb: RawRPCCallbacks,
  ) => () => void;
  createRawDataChannel: (label: string) => RTCDataChannel | null;
}

declare global {
  interface Window {
    __TAKO_P2P_HOST_BRIDGE__?: ParentP2PBridge;
  }
}

const HOST_UI_HTML_CACHE = 'tako-host-ui-html-v2';

function getParentP2PBridge(): ParentP2PBridge | null {
  if (typeof window === 'undefined') return null;
  try {
    if (window.parent && window.parent !== window && window.parent.__TAKO_P2P_HOST_BRIDGE__) {
      return window.parent.__TAKO_P2P_HOST_BRIDGE__;
    }
  } catch {
    // cross-origin guard
  }
  return null;
}

async function ensureServiceWorkerControlling(timeoutMs = 5000): Promise<void> {
  if (!window.isSecureContext)
    throw new Error('Open the Hub over HTTPS to load the PC interface.');
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator))
    throw new Error('This browser does not allow Service Workers. Enable site data for the Hub, then reload.');
  let registration: ServiceWorkerRegistration;
  try {
    registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not register the Hub Service Worker: ${detail}`);
  }
  // A previously installed Hub worker may still control this tab. Only use the
  // namespaced loader after that worker explicitly confirms the current protocol.
  return new Promise<void>((resolve, reject) => {
    let finished = false;
    let incompatible = false;
    let probeError = '';
    let claimRequested = false;
    const channels: MessageChannel[] = [];
    const finish = (error?: string) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', probe);
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
      if (error) reject(new Error(error));
      else resolve();
    };
    const probe = () => {
      const controller = navigator.serviceWorker.controller;
      if (!controller) {
        if (!claimRequested && registration.active?.state === 'activated') {
          claimRequested = true;
          try { registration.active.postMessage({ type: 'TAKO_SW_CLAIM' }); }
          catch (error) { probeError = error instanceof Error ? error.message : String(error); }
        }
        return;
      }
      const channel = new MessageChannel();
      channels.push(channel);
      channel.port1.onmessage = (event) => {
        if (event.data?.version === 2 && event.data?.loader_version === 3) finish();
        else incompatible = true;
      };
      try {
        controller.postMessage({ type: 'TAKO_SW_HELLO' }, [channel.port2]);
      } catch (error) {
        probeError = error instanceof Error ? error.message : String(error);
      }
    };
    const timer = window.setTimeout(() => {
      if (!navigator.serviceWorker.controller)
        finish('The Hub Service Worker is not controlling this tab. Turn off "Bypass for network" in DevTools > Application > Service Workers, then reload the Hub.');
      else if (incompatible)
        finish('The Hub Service Worker is out of date. Reload the Hub; update the Hub server if this continues.');
      else
        finish(`The Hub Service Worker did not respond. Reload the Hub.${probeError ? ` ${probeError}` : ''}`);
    }, timeoutMs);
    navigator.serviceWorker.addEventListener('controllerchange', probe);
    probe();
  });
}

interface PendingRPCCall {
  cb: RawRPCCallbacks;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob(pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function verifyHostEd25519Signature(
  pubKeyB64Url: string | undefined,
  sigB64Url: string | undefined,
  offerSDP: string,
  answerSDP: string,
): Promise<boolean> {
  if (!pubKeyB64Url) return true;
  if (!sigB64Url) return false;
  if (typeof crypto === 'undefined' || !crypto.subtle) return true;
  try {
    const pubBytes = base64UrlToBytes(pubKeyB64Url);
    const sigBytes = base64UrlToBytes(sigB64Url);
    const key = await crypto.subtle.importKey(
      'raw',
      pubBytes.buffer as ArrayBuffer,
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const data = new TextEncoder().encode(`${offerSDP}\n${answerSDP}`);
    return await crypto.subtle.verify(
      { name: 'Ed25519' },
      key,
      sigBytes.buffer as ArrayBuffer,
      data,
    );
  } catch {
    // Older WebViews without WebCrypto Ed25519 support fall back to DTLS fingerprint binding
    return true;
  }
}

// WebSocket-compatible wrapper over an ordered RTCDataChannel (`tako-ws:<path>`)
class VirtualP2PWebSocket {
  public static readonly CONNECTING = 0;
  public static readonly OPEN = 1;
  public static readonly CLOSING = 2;
  public static readonly CLOSED = 3;

  public binaryType: BinaryType = 'arraybuffer';
  public readyState: number = VirtualP2PWebSocket.CONNECTING;
  public onopen: ((ev: Event) => void) | null = null;
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;
  public onerror: ((ev: Event) => void) | null = null;

  private dc: RTCDataChannel;
  private openTimer: number;

  private finishClose(): void {
    window.clearTimeout(this.openTimer);
    if (this.readyState === VirtualP2PWebSocket.CLOSED) return;
    this.readyState = VirtualP2PWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code: 1000, wasClean: true }));
  }

  constructor(dc: RTCDataChannel) {
    this.dc = dc;
    this.dc.binaryType = 'arraybuffer';
    this.openTimer = window.setTimeout(() => {
      this.onerror?.(new Event('error'));
      this.close();
    }, 10_000);

    this.dc.onopen = () => {
      window.clearTimeout(this.openTimer);
      if (this.readyState !== VirtualP2PWebSocket.CONNECTING) return;
      this.readyState = VirtualP2PWebSocket.OPEN;
      this.onopen?.(new Event('open'));
    };

    this.dc.onmessage = (ev) => {
      let dataOut: unknown = ev.data;
      // Copy cross-realm ArrayBuffers into this window's own ArrayBuffer constructor
      // so `ev.data instanceof ArrayBuffer` is always true inside Host-UI iframes.
      if (
        typeof dataOut !== 'string' &&
        dataOut &&
        typeof (dataOut as ArrayBuffer).byteLength === 'number'
      ) {
        const src = new Uint8Array(dataOut as ArrayBuffer);
        const localBuf = new ArrayBuffer(src.byteLength);
        new Uint8Array(localBuf).set(src);
        dataOut = localBuf;
      }
      this.onmessage?.(new MessageEvent('message', { data: dataOut }));
    };

    this.dc.onerror = () => {
      this.onerror?.(new Event('error'));
      this.close();
    };

    this.dc.onclose = () => {
      this.finishClose();
    };

    if (this.dc.readyState === 'open') {
      window.setTimeout(() => {
        if (this.readyState === VirtualP2PWebSocket.CONNECTING) {
          window.clearTimeout(this.openTimer);
          this.readyState = VirtualP2PWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }
      }, 0);
    }
  }

  public send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.dc.readyState !== 'open') return;
    if (typeof data === 'string') {
      this.dc.send(data);
    } else if (data instanceof ArrayBuffer) {
      this.dc.send(data);
    } else if (ArrayBuffer.isView(data)) {
      const view = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
      this.dc.send(view);
    } else if (data instanceof Blob) {
      void data.arrayBuffer().then((buf) => {
        if (this.dc.readyState === 'open') this.dc.send(buf);
      });
    }
  }

  public close(): void {
    if (this.readyState === VirtualP2PWebSocket.CLOSED) return;
    this.readyState = VirtualP2PWebSocket.CLOSING;
    try {
      this.dc.close();
    } catch {
      // ignore
    }
    this.finishClose();
  }
}

export class P2PSessionController {
  private state: ActiveP2PHostState = {
    phase: 'idle',
    hubOrigin: '',
    host: null,
    routeMode: 'direct',
  };

  private pc: RTCPeerConnection | null = null;
  private relay: RelayTransport | null = null;
  private rpcChannel: RTCDataChannel | null = null;
  private signalWs: WebSocket | null = null;
  private cancelDirectAttempt: (() => void) | null = null;
  private seqCounter = 1;
  private pendingRPC = new Map<number, PendingRPCCall>();
  private listeners = new Set<(state: ActiveP2PHostState) => void>();
  private swBridgeInstalled = false;
  private readonly uiScope = Math.random().toString(36).slice(2) + Date.now().toString(36);
  private hostUIRoot = '';

  private lastSwNotifyAt = 0;
  private generation = 0;
  private cancelConnect: (() => void) | null = null;
  private recoveryTimer: number | undefined;
  private verifiedHostId: string | null = null;
  private checkingConnection: Promise<void> | null = null;
  private authorizationRevoked = false;
  private lastResponseAt = 0;

  public hasFreshConnection(maxAge = 5000): boolean {
    return this.state.phase === 'connected' && this.isActive() && Date.now() - this.lastResponseAt < maxAge;
  }
  private connectionProvider?: (origin: string, host: HubHostInfo) => Promise<P2PSessionController>;
  private sharedConnection: P2PSessionController | null = null;
  private sharedUnsubscribe?: () => void;
  private sharedCalls = new Set<() => void>();
  private sharedChannels = new Set<RTCDataChannel>();

  public setConnectionProvider(provider: (origin: string, host: HubHostInfo) => Promise<P2PSessionController>): void {
    this.connectionProvider = provider;
  }

  public usesConnection(source: P2PSessionController): boolean {
    return this.sharedConnection === source;
  }
  private lastSuccessfulRoute?: {
    origin: string; hostID: string; publicKey: string; network: string;
    mode: P2PRouteMode; at: number;
  };

  private networkHint(): string {
    const connection = (navigator as Navigator & {
      connection?: { type?: string; effectiveType?: string };
    }).connection;
    return `${connection?.type || ''}:${connection?.effectiveType || ''}`;
  }

  constructor(private readonly headless = false) {
    if (headless) return;
    if (typeof window === 'undefined' || getParentP2PBridge()) return;
    const resume = () => {
      if (document.visibilityState === 'visible') void this.checkConnection();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', resume);
    window.setInterval(resume, 20_000);
  }

  public restoreSavedHost(): void {
    if (getParentP2PBridge() || this.state.phase !== 'idle') return;
    try {
      const saved = JSON.parse(localStorage.getItem(LAST_HOST_KEY) || 'null');
      if (saved?.host?.id && saved.hubOrigin) {
        void this.connect(saved.hubOrigin, saved.host).catch(() => {});
      }
    } catch {
      /* Storage may be unavailable. */
    }
  }

  public checkConnection(): Promise<void> {
    if (this.sharedConnection) return this.sharedConnection.checkConnection();
    if (this.checkingConnection) return this.checkingConnection;
    this.checkingConnection = this.performConnectionCheck().finally(() => { this.checkingConnection = null; });
    return this.checkingConnection;
  }

  private async performConnectionCheck(): Promise<void> {
    if (!this.state.host || this.authorizationRevoked) return;
    if (this.state.phase === 'failed' || this.state.phase === 'reconnecting') {
      if (this.cancelConnect || this.recoveryTimer !== undefined) return;
      this.scheduleRecovery(0);
      return;
    }
    if (!this.isActive()) return;
    const generation = this.generation;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await this.fetchOverP2P('/api/v1/health', { signal: controller.signal });
      if (!response.ok) throw new Error('Host health check failed');
      await response.arrayBuffer();
      this.lastResponseAt = Date.now();
    } catch {
      if (generation === this.generation) this.scheduleRecovery(0);
    } finally {
      window.clearTimeout(timer);
    }
  }

  private scheduleRecovery(delay = 250): void {
    if (this.sharedConnection) {
      this.sharedConnection.scheduleRecovery(delay);
      return;
    }
    if (!this.state.host) return;
    const { hubOrigin, host } = this.state;
    this.closeTransport();
    this.updateState({
      phase: 'reconnecting',
      error: undefined,
      ...(!this.verifiedHostId ? { hostUiUrl: undefined, hostBuildId: undefined } : {}),
    });
    if (document.visibilityState !== 'visible') return;
    this.recoveryTimer = window.setTimeout(() => {
      this.recoveryTimer = undefined;
      const attempt = this.connect(hubOrigin, host, true);
      void attempt.catch((error) => {
        if (
          error?.message !== 'P2P connection cancelled' &&
          this.state.host?.id === host.id &&
          this.state.hubOrigin === hubOrigin &&
          this.state.phase === 'reconnecting'
        )
          this.scheduleRecovery(5000);
      });
    }, delay);
  }

  public getState(): ActiveP2PHostState {
    const parent = getParentP2PBridge();
    if (parent) {
      return { ...parent.getState(), hostUiUrl: undefined };
    }
    return this.state;
  }

  public isActive(): boolean {
    const parent = getParentP2PBridge();
    if (parent) return parent.isActive();
    if (this.sharedConnection) return this.sharedConnection.isActive();
    return (
      (this.state.phase === 'connected' ||
        this.state.phase === 'syncing-ui' ||
        this.state.phase === 'reconnecting') &&
      (this.pc !== null || this.relay !== null) &&
      this.rpcChannel !== null &&
      this.rpcChannel.readyState === 'open'
    );
  }

  public subscribe(listener: (state: ActiveP2PHostState) => void): () => void {
    const parent = getParentP2PBridge();
    if (parent) {
      return parent.subscribe((st) => listener({ ...st, hostUiUrl: undefined }));
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private updateState(patch: Partial<ActiveP2PHostState>): void {
    this.state = { ...this.state, ...patch };
    this.notifyServiceWorker(this.isActive(), this.state.hostBuildId);
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  private notifyServiceWorker(active: boolean, hostBuildId?: string): void {
    if (this.headless) return;
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      getParentP2PBridge()
    ) {
      return;
    }
    this.ensureServiceWorkerBridge();
    this.lastSwNotifyAt = Date.now();
    try {
      navigator.serviceWorker.controller?.postMessage({
        type: 'TAKO_P2P_STATUS',
        scope: this.uiScope,
        hostUIRoot: this.hostUIRoot,
        active,
        hostBuildId: active ? hostBuildId || '' : '',
      });
    } catch {
      // ignore
    }
  }

  private keepServiceWorkerWarm(): void {
    if (getParentP2PBridge()) return;
    if (Date.now() - this.lastSwNotifyAt > 12_000) {
      this.notifyServiceWorker(this.isActive(), this.state.hostBuildId);
    }
  }

  private ensureServiceWorkerBridge(): void {
    if (
      this.swBridgeInstalled ||
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator)
    ) {
      return;
    }
    this.swBridgeInstalled = true;
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const msg = ev.data;
      const port = ev.ports?.[0];
      if (msg?.type === 'TAKO_SW_ASSET_PROGRESS' && msg.scope === this.uiScope) {
        window.dispatchEvent(
          new CustomEvent('tako:host-ui-progress', { detail: { ...msg, root: this.hostUIRoot } }),
        );
        return;
      }
      if (msg?.type === 'TAKO_SW_REANNOUNCE') {
        this.notifyServiceWorker(this.isActive(), this.state.hostBuildId);
        return;
      }
      if (!msg || msg.type !== 'TAKO_SW_FETCH' || !port || msg.scope !== this.uiScope) return;
      void this.handleServiceWorkerFetch(msg, port);
    });
  }

  private async handleServiceWorkerFetch(
    msg: { method?: string; path: string; headers?: Record<string, string> },
    port: MessagePort,
  ): Promise<void> {
    const abort = new AbortController();
    port.onmessage = (event) => {
      if (event.data?.type === 'cancel') abort.abort();
    };
    try {
      const res = await this.fetchOverP2P(msg.path, {
        signal: abort.signal,
        method: msg.method || 'GET',
        headers: msg.headers,
      });
      const headersObj: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headersObj[k] = v;
      });
      port.postMessage({ type: 'head', status: res.status, headers: headersObj });
      if (res.body) {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const copy = new Uint8Array(value);
            port.postMessage({ type: 'chunk', buffer: copy.buffer }, [copy.buffer]);
          }
        }
      }
      port.postMessage({ type: 'end' });
    } catch (err) {
      port.postMessage({
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      port.onmessage = null;
      port.close();
    }
  }

  public disconnect(): void {
    const parent = getParentP2PBridge();
    if (parent) {
      parent.disconnect();
      return;
    }
    try {
      if (!this.headless) localStorage.removeItem(LAST_HOST_KEY);
    } catch {}
    this.closeTransport();
    this.hostUIRoot = '';
    this.verifiedHostId = null;
    this.updateState({
      phase: 'idle',
      host: null,
      hostBuildId: undefined,
      hostUiUrl: undefined,
      error: undefined,
    });
  }

  private closeTransport(): void {
    this.generation++;
    window.clearTimeout(this.recoveryTimer);
    this.recoveryTimer = undefined;
    this.cancelConnect?.();
    this.cancelConnect = null;
    this.sharedUnsubscribe?.();
    this.sharedUnsubscribe = undefined;
    this.sharedConnection = null;
    for (const stop of [...this.sharedCalls]) stop();
    this.sharedCalls.clear();
    for (const channel of this.sharedChannels) {
      try { channel.close(); } catch {}
    }
    this.sharedChannels.clear();
    if (this.signalWs) {
      this.signalWs.onclose = this.signalWs.onerror = this.signalWs.onmessage = null;
      try {
        this.signalWs.close(1000, 'disconnect');
      } catch {}
      this.signalWs = null;
    }
    this.cancelDirectAttempt?.();
    this.cancelDirectAttempt = null;
    this.relay?.close();
    this.relay = null;
    if (this.rpcChannel) {
      this.rpcChannel.onclose = this.rpcChannel.onerror = this.rpcChannel.onopen = null;
      try {
        this.rpcChannel.close();
      } catch {}
      this.rpcChannel = null;
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.onicecandidate = null;
      try {
        this.pc.close();
      } catch {}
      this.pc = null;
    }
    const calls = [...this.pendingRPC.values()];
    this.pendingRPC.clear();
    for (const call of calls) {
      call.cb.onError('P2P session disconnected');
    }
  }

  private async prepareHostUIBundle(): Promise<{
    hostBuildId?: string;
    hostUiUrl?: string;
    hostUIAssets?: Record<string, number>;
  }> {
    const generation = this.generation;
    const hostID = this.state.host?.id;
    const assertCurrent = () => {
      if (generation !== this.generation || !hostID || this.state.host?.id !== hostID)
        throw new Error('PC connection changed while loading its interface');
    };
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await this.fetchOverP2P('/api/v1/ui-bundle/manifest', {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`PC interface request failed (HTTP ${res.status})`);
      const manifest = (await res.json()) as {
        build_id?: string;
        index_html?: string;
        startup_assets?: Record<string, number>;
      };
      const remoteBuildId = manifest.build_id?.trim() || '';
      const indexHtml = manifest.index_html || '';
      if (!remoteBuildId || !indexHtml) throw new Error('PC UI manifest is incomplete');

      await ensureServiceWorkerControlling();
      if (typeof caches === 'undefined')
        throw new Error('Browser storage is unavailable for the PC interface. Enable site data for the Hub, then reload.');
      assertCurrent();
      const root = `/__tako_host_ui/${this.uiScope}/${encodeURIComponent(hostID!)}/${encodeURIComponent(remoteBuildId)}/`;
      const hostUiUrl = root + 'index.html';
      this.hostUIRoot = root;
      this.notifyServiceWorker(true, remoteBuildId);
      // Root-relative public assets belong to this PC too. Vite chunks use ./.
      const bootstrap = `<script>(function(){
        var ready=false;
        function notify(type){parent.postMessage({type:type,path:location.pathname},location.origin);}
        addEventListener('tako:ui-ready',function(){ready=true;notify('TAKO_HOST_UI_READY');});
        addEventListener('message',function(event){if(event.source===parent && event.origin===location.origin && event.data && event.data.type==='TAKO_HOST_UI_PING' && ready)notify('TAKO_HOST_UI_READY');});
        addEventListener('error',function(event){if(event.error || event.target && /^(SCRIPT|LINK)$/.test(event.target.tagName))notify('TAKO_HOST_UI_ERROR');},true);
        addEventListener('unhandledrejection',function(){notify('TAKO_HOST_UI_ERROR');});
        addEventListener('tako:ui-error',function(){notify('TAKO_HOST_UI_ERROR');});
      })();<\/script>`;
      const scopedHtml = indexHtml
        .replace(/((?:src|href)=["'])\/(?!\/)/g, `$1${root}`)
        .replace(/<head[^>]*>/i, (head) => head + bootstrap);
      const htmlCache = await caches.open(HOST_UI_HTML_CACHE);
      await htmlCache.put(
        hostUiUrl,
        new Response(scopedHtml, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }),
      );
      assertCurrent();
      return { hostBuildId: remoteBuildId, hostUiUrl, hostUIAssets: manifest.startup_assets };
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** Workspace owns its UI and streams; the catalog owns the authenticated transport. */
  private async connectShared(originRaw: string, host: HubHostInfo, recovering: boolean): Promise<void> {
    this.closeTransport();
    const generation = this.generation;
    const origin = normalizeOrigin(originRaw);
    if (!recovering) {
      this.hostUIRoot = '';
      this.verifiedHostId = null;
    }
    this.updateState({ phase: recovering ? 'reconnecting' : 'signaling', hubOrigin: origin, host,
      ...(!recovering ? {hostUiUrl: undefined, hostBuildId: undefined, hostUIAssets: undefined} : {}), error: undefined });
    await new Promise<void>((resolve, reject) => {
      let completed = false;
      let epoch = 0;
      let preparing = false;
      const current = () => generation === this.generation;
      const fail = (message: string) => {
        if (!current()) return;
        this.cancelConnect = null;
        this.closeTransport();
        this.updateState({phase: 'failed', error: message});
        if (!completed) { completed = true; reject(new Error(message)); }
      };
      this.cancelConnect = () => {
        if (!completed) { completed = true; reject(new Error('P2P connection cancelled')); }
      };
      const savedKey = loadSavedQRCredentials(origin).find(c => c.hostId === host.id)?.publicKey;
      if (savedKey && host.public_key && savedKey !== host.public_key) {
        fail('The PC identity changed since pairing. Verify the PC and pair again.');
        return;
      }
      void this.connectionProvider!(origin, host).then(source => {
        if (!current()) return;
        const identity = source.getState();
        const pinnedKey = loadSavedQRCredentials(origin).find(c => c.hostId === host.id)?.publicKey || host.public_key;
        if (source === this || !source.headless || identity.host?.id !== host.id || identity.hubOrigin !== origin ||
          (pinnedKey && identity.host.public_key !== pinnedKey)) {
          fail('The prepared connection does not match the selected PC identity.');
          return;
        }
        this.sharedConnection = source;
        const sync = (state: ActiveP2PHostState) => {
          if (!current()) return;
          if (state.phase === 'idle' || state.phase === 'failed' || state.host?.id !== host.id) {
            fail(state.error || 'The prepared PC connection was closed.');
            return;
          }
          if (state.phase !== 'connected' || !source.isActive()) {
            epoch++;
            preparing = false;
            for (const channel of this.sharedChannels) { try { channel.close(); } catch {} }
            this.sharedChannels.clear();
            this.updateState({phase: this.verifiedHostId || state.phase === 'connected' ? 'reconnecting' : state.phase,
              routeMode: state.routeMode, error: state.error});
            return;
          }
          if (preparing) return;
          preparing = true;
          const job = ++epoch;
          this.updateState({phase: this.verifiedHostId ? 'reconnecting' : 'syncing-ui', routeMode: state.routeMode, error: undefined});
          void this.prepareHostUIBundle().then(bundle => {
            if (!current() || job !== epoch) return;
            preparing = false;
            this.verifiedHostId = host.id;
            this.cancelConnect = null;
            try { localStorage.setItem(LAST_HOST_KEY, JSON.stringify({hubOrigin: origin, host: state.host})); } catch {}
            this.updateState({phase: 'connected', host: state.host, routeMode: state.routeMode, ...bundle, error: undefined});
            if (!completed) { completed = true; resolve(); }
          }).catch(error => {
            if (current() && job === epoch) fail(error instanceof Error ? error.message : String(error));
          });
        };
        this.sharedUnsubscribe = source.subscribe(sync);
        sync(source.getState());
      }).catch(error => fail(error instanceof Error ? error.message : String(error)));
    });
  }

  public async connect(hubOriginRaw: string, host: HubHostInfo, recovering = false): Promise<void> {
    if (!this.headless && this.connectionProvider) return this.connectShared(hubOriginRaw, host, recovering);
    if (!recovering) {
      this.authorizationRevoked = false;
      this.hostUIRoot = '';
    }
    if (!recovering || this.state.host?.id !== host.id) this.verifiedHostId = null;
    this.closeTransport();
    const generation = this.generation;
    const hubOrigin = normalizeOrigin(hubOriginRaw);
    this.updateState({
      phase: recovering ? 'reconnecting' : 'signaling',
      hubOrigin,
      host,
      routeMode: 'direct',
      ...(!recovering ? { hostBuildId: undefined, hostUiUrl: undefined } : {}),
      error: undefined,
    });

    const qrCred = loadSavedQRCredentials(hubOrigin).find((c) => c.hostId === host.id);
    if (qrCred?.publicKey) {
      if (host.public_key && host.public_key !== qrCred.publicKey) {
        this.closeTransport();
        const error = 'The PC identity changed since pairing. Verify the PC and pair again.';
        this.updateState({ phase: 'failed', error });
        throw new Error(error);
      }
      host = { ...host, public_key: qrCred.publicKey };
      this.updateState({ host });
    }
    const sessTok = getSavedHubSessionToken(hubOrigin);
    const last = this.lastSuccessfulRoute;
    // A failed recovery changes phase/routeMode, but must not erase the last
    // verified working path. Retry that path without another blocked-ICE wait.
    const preferRelay = last?.mode === 'hub' && last.origin === hubOrigin &&
      last.hostID === host.id && last.publicKey === (host.public_key || '') &&
      last.network === this.networkHint() && (recovering || Date.now() - last.at < 300_000);

    const wsProto = hubOrigin.startsWith('https://') ? 'wss://' : 'ws://';
    const wsHost = hubOrigin.replace(/^https?:\/\//, '');
    const sp = new URLSearchParams({ host_id: host.id });
    if (qrCred?.resumeToken) sp.set('resume_token', qrCred.resumeToken);
    if (sessTok) sp.set('session_token', sessTok);

    const wsUrl = `${wsProto}${wsHost}/api/hub/v1/ws/signal?${sp.toString()}`;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let initializing = false;
      let ready = false;
      let initializationTimer: number | undefined;
      let fallbackTimer: number | undefined;
      let relayPolicy = DEFAULT_RELAY_SETTINGS;
      let relaySupported = false;
      let relayStarted = false;
      let routesSupported = false;
      let directAttempt: Awaited<ReturnType<typeof createDirectAttempt>> | undefined;
      const pendingRouteAnswers: any[] = [];
      let sessionID = '';
      let handshake: Awaited<ReturnType<typeof createRelayHandshake>> | undefined;
      const fail = (reason: string) => {
        if (ready || generation !== this.generation) return;
        settled = true;
        initializing = false;
        window.clearTimeout(timeoutId);
        window.clearTimeout(initializationTimer);
        window.clearTimeout(fallbackTimer);
        this.cancelConnect = null;
        this.closeTransport();
        this.updateState({
          phase: recovering ? 'reconnecting' : 'failed',
          hubOrigin,
          host,
          error: reason,
        });
        reject(new Error(reason));
      };

      let timeoutId = window.setTimeout(() => {
        fail(
          relayPolicy.enabled
            ? 'Direct connection timed out. Update the Hub and PC to enable automatic Hub relay.'
            : 'Direct connection timed out. Hub relay is disabled by the administrator.',
        );
      }, 14_000);
      this.cancelConnect = () => {
        window.clearTimeout(timeoutId);
        window.clearTimeout(initializationTimer);
        window.clearTimeout(fallbackTimer);
        settled = true;
        reject(new Error('P2P connection cancelled'));
      };

      const ws = new WebSocket(wsUrl);
      this.signalWs = ws;

      let pc: RTCPeerConnection | null = null;
      let localOfferSDP = '';
      let remoteDescSet = false;
      const queuedCandidates: RTCIceCandidateInit[] = [];

      const transportOpened = async (routeMode: P2PRouteMode) => {
        if (settled || initializing || generation !== this.generation) return;
        initializing = true;
        window.clearTimeout(timeoutId);
        window.clearTimeout(fallbackTimer);
        window.clearTimeout(initializationTimer);
        initializationTimer = window.setTimeout(() => {
          if (generation === this.generation) this.scheduleRecovery(0);
        }, 15_000);
        if (!routesSupported && routeMode !== 'hub') {
          try {
            ws.close(1000, 'p2p-established');
          } catch {}
          this.signalWs = null;
        }
        if (routeMode === 'direct') {
          this.cancelDirectAttempt?.();
          this.cancelDirectAttempt = null;
        }
        this.updateState({
          phase: recovering ? 'reconnecting' : 'syncing-ui',
          routeMode,
          error: undefined,
        });
        let bundle: Pick<ActiveP2PHostState, 'hostBuildId' | 'hostUiUrl' | 'hostUIAssets'>;
        try {
          const probe = new AbortController();
          const timer = window.setTimeout(() => probe.abort(), 5000);
          try {
            const response = await this.fetchOverP2P('/api/v1/health', { signal: probe.signal });
            const health = await response.json();
            if (!response.ok || health?.status !== 'ok')
              throw new Error('PC API health verification failed');
          } finally {
            window.clearTimeout(timer);
          }
          bundle = this.headless ? {} : await this.prepareHostUIBundle();
        } catch (error) {
          fail(
            `Connected transport could not reach PC API: ${error instanceof Error ? error.message : String(error)}`,
          );
          return;
        }
        const { hostBuildId, hostUiUrl, hostUIAssets } = bundle;
        if (generation !== this.generation) return;
        window.clearTimeout(initializationTimer);
        this.cancelConnect = null;
        settled = true;
        ready = true;
        initializing = false;
        this.verifiedHostId = host.id;
        this.lastResponseAt = Date.now();
        this.lastSuccessfulRoute = {
          origin: hubOrigin, hostID: host.id, publicKey: host.public_key || '',
          network: this.networkHint(), mode: routeMode, at: Date.now(),
        };
        try {
          if (!this.headless) localStorage.setItem(LAST_HOST_KEY, JSON.stringify({ hubOrigin, host }));
        } catch {}
        this.updateState({
          phase: 'connected',
          routeMode,
          ...(hostBuildId
            ? { hostBuildId, hostUiUrl, hostUIAssets }
            : recovering
              ? {}
              : { hostBuildId, hostUiUrl, hostUIAssets }),
          error: undefined,
        });
        resolve();
      };
      const startRelay = async () => {
        if (settled || initializing || relayStarted || generation !== this.generation) return;
        if (!relaySupported) {
          fail('This Hub does not support automatic relay; update the Hub.');
          return;
        }
        relayStarted = true;
        this.cancelDirectAttempt?.();
        this.cancelDirectAttempt = null;
        window.clearTimeout(fallbackTimer);
        window.clearTimeout(timeoutId);
        timeoutId = window.setTimeout(
          () => fail('Encrypted Hub relay handshake timed out. Update the PC app and reconnect.'),
          14_000,
        );
        if (this.rpcChannel) {
          this.rpcChannel.onopen = this.rpcChannel.onclose = this.rpcChannel.onerror = null;
          this.rpcChannel.close();
          this.rpcChannel = null;
        }
        if (pc) {
          pc.onconnectionstatechange = null;
          pc.onicecandidate = null;
          pc.close();
          pc = null;
          this.pc = null;
        }
        this.updateState({
          phase: recovering ? 'reconnecting' : 'relaying',
          routeMode: 'hub',
          error: undefined,
        });
        handshake = await createRelayHandshake(host.id, sessionID, host.public_key || '');
        if (generation !== this.generation) return;
        ws.send(JSON.stringify(handshake.offer));
      };
      const fallback = (reason: string) => {
        if (relayStarted || settled || initializing) return;
        if (relaySupported)
          void startRelay().catch((error) => fail(String(error.message || error)));
        else fail(reason);
      };

      ws.onerror = () => {
        if (!settled) fail('Failed to reach Tako Hub signaling endpoint');
      };

      ws.onclose = (ev) => {
        if (ev.code === 1008 && /revoked/i.test(ev.reason)) {
          this.authorizationRevoked = true;
          try {
            localStorage.removeItem(LAST_HOST_KEY);
          } catch {}
          if (!ready) {
            fail('Device access revoked. Pair this device again to reconnect.');
            return;
          }
          this.closeTransport();
          this.updateState({
            phase: 'failed',
            error: 'Device access revoked. Pair this device again to reconnect.',
          });
          return;
        }
        if ((relayStarted || routesSupported) && ready && generation === this.generation) {
          this.scheduleRecovery();
          return;
        }
        if (!ready && (!initializing || relayStarted)) {
          fail(ev.reason || 'Signaling closed before P2P tunnel opened');
        }
      };

      ws.onmessage = async (ev) => {
        if (generation !== this.generation) return;
        let messageType = '';
        try {
          const msg = JSON.parse(String(ev.data));
          messageType = String(msg.type || '');
          if (msg.type === 'route.answer') {
            if (directAttempt) void directAttempt.accept(msg).catch(() => {});
            else pendingRouteAnswers.push(msg);
            return;
          }
          if (msg.type === 'relay.error') {
            fail(msg.error || 'Hub relay failed');
            return;
          }
          if (msg.type === 'relay.data' && this.relay) {
            this.relay.receive(msg);
            return;
          }
          if (msg.type === 'relay.answer' && handshake && relayStarted && !this.relay) {
            const cipher = await handshake.accept(msg);
            if (generation !== this.generation) return;
            const relay = new RelayTransport(
              cipher,
              relaySocketSender(ws, relayPolicy, () => generation === this.generation),
              (error) => {
                if (generation !== this.generation) return;
                if (settled) this.scheduleRecovery();
                else fail(error.message);
              },
              relayPolicy,
            );
            this.relay = relay;
            const rpc = relay.createChannel('tako-rpc');
            this.rpcChannel = rpc;
            this.bindRPCChannel(rpc);
            rpc.onopen = () => {
              void transportOpened('hub');
            };
            rpc.onclose = rpc.onerror = () => {
              if (generation !== this.generation) return;
              if (settled) this.scheduleRecovery();
              else fail('Hub relay channel closed');
            };
            return;
          }
          if (msg.type === 'signal.error') {
            fallback(msg.error || 'Host rejected P2P signaling');
            return;
          }

          if (msg.type === 'signal.ready') {
            if (pc || relayStarted) return;
            relayPolicy = normalizeRelaySettings(msg.relay_settings);
            relaySupported = msg.relay_supported === true && relayPolicy.enabled;
            sessionID = String(msg.session_id || '');
            routesSupported = msg.routes_supported === true;
            if (preferRelay && relaySupported) {
              await startRelay();
              return;
            }
            if (routesSupported) {
              void createDirectAttempt(
                host.id,
                sessionID,
                host.public_key,
                relayPolicy,
                (connection) => {
                  if (settled || initializing || relayStarted || generation !== this.generation) {
                    connection.socket.close();
                    return;
                  }
                  if (this.rpcChannel) {
                    this.rpcChannel.onclose =
                      this.rpcChannel.onerror =
                      this.rpcChannel.onopen =
                        null;
                    this.rpcChannel.close();
                  }
                  if (pc) {
                    pc.onconnectionstatechange = null;
                    pc.onicecandidate = null;
                    pc.close();
                    pc = null;
                    this.pc = null;
                  }
                  this.relay = connection.transport;
                  this.rpcChannel = connection.rpc;
                  this.seqCounter = Math.max(this.seqCounter, 2);
                  this.bindRPCChannel(connection.rpc);
                  connection.onLost = () => {
                    if (generation !== this.generation) return;
                    if (ready) this.scheduleRecovery(0);
                    else fail('Direct connection closed');
                  };
                  void transportOpened(connection.kind);
                },
              )
                .then((attempt) => {
                  if (generation !== this.generation || settled || initializing || relayStarted) {
                    attempt.cancel();
                    return;
                  }
                  directAttempt = attempt;
                  this.cancelDirectAttempt = attempt.cancel;
                  ws.send(JSON.stringify(attempt.offer));
                  for (const answer of pendingRouteAnswers.splice(0))
                    void attempt.accept(answer).catch(() => {});
                })
                .catch(() => {});
            }
            if (relaySupported) {
              window.clearTimeout(timeoutId);
              timeoutId = window.setTimeout(
                () => fail('Connection timed out'),
                DIRECT_CONNECT_TRIAL_MS + 14000,
              );
            }
            if (relaySupported)
              fallbackTimer = window.setTimeout(
                () => fallback('Direct connection timed out'),
                DIRECT_CONNECT_TRIAL_MS,
              );
            this.updateState({ phase: recovering ? 'reconnecting' : 'punching' });
            try {
              pc = new RTCPeerConnection({ iceServers: [] });
            } catch {
              fallback('WebRTC is unavailable');
              return;
            }
            this.pc = pc;

            pc.onicecandidate = (candEv) => {
              if (candEv.candidate && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'signal.candidate',
                    candidate: candEv.candidate.toJSON(),
                  }),
                );
              }
            };

            pc.onconnectionstatechange = () => {
              if (!pc || generation !== this.generation) return;
              if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
                if (settled) {
                  this.scheduleRecovery();
                } else {
                  fallback('Direct P2P ICE negotiation failed');
                }
              } else if (pc.connectionState === 'disconnected' && settled) {
                void this.checkConnection();
              }
            };

            const rpc = pc.createDataChannel('tako-rpc', { ordered: true });
            rpc.binaryType = 'arraybuffer';
            this.rpcChannel = rpc;
            this.bindRPCChannel(rpc);
            rpc.onclose = () => {
              if (generation !== this.generation) return;
              if (settled) this.scheduleRecovery();
              else fallback('P2P channel closed before initialization');
            };
            rpc.onerror = rpc.onclose;

            rpc.onopen = async () => {
              if (relayStarted || settled || generation !== this.generation) return;
              window.clearTimeout(timeoutId);
              window.clearTimeout(fallbackTimer);
              initializationTimer = window.setTimeout(() => {
                if (generation === this.generation) this.scheduleRecovery(0);
              }, 15_000);
              if (!relayStarted) await transportOpened('direct');
            };

            const offeringPeer = pc;
            const offer = await offeringPeer.createOffer();
            if (generation !== this.generation || pc !== offeringPeer || relayStarted || settled || initializing) return;
            await offeringPeer.setLocalDescription(offer);
            if (generation !== this.generation || pc !== offeringPeer || relayStarted || settled || initializing) return;
            localOfferSDP = offer.sdp || '';
            ws.send(
              JSON.stringify({ type: 'signal.offer', sdp: localOfferSDP, lease: routesSupported }),
            );
            return;
          }

          if (msg.type === 'signal.answer' && pc) {
            const answeringPeer = pc;
            const validSig = await verifyHostEd25519Signature(
              host.public_key,
              msg.signature,
              localOfferSDP,
              msg.sdp || '',
            );
            if (generation !== this.generation || pc !== answeringPeer || relayStarted) return;
            if (!validSig) {
              fail('Cryptographic host key verification failed!');
              return;
            }
            await answeringPeer.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
            if (generation !== this.generation || pc !== answeringPeer || relayStarted) return;
            remoteDescSet = true;
            for (const c of queuedCandidates.splice(0)) {
              await answeringPeer.addIceCandidate(c).catch(() => {});
            }
            return;
          }

          if (msg.type === 'signal.candidate' && pc && msg.candidate) {
            if (!remoteDescSet) {
              queuedCandidates.push(msg.candidate);
            } else {
              await pc.addIceCandidate(msg.candidate).catch(() => {});
            }
          }
        } catch (err) {
          // Closing a losing ICE attempt can reject its outstanding promises.
          // A late error from it must not tear down the new relay handshake.
          if (relayStarted && messageType.startsWith('signal.')) return;
          fail(err instanceof Error ? err.message : String(err));
        }
      };
    });
  }

  private bindRPCChannel(dc: RTCDataChannel): void {
    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let frame: {
          t: string;
          seq: number;
          status?: number;
          headers?: Record<string, string>;
          error?: string;
        };
        try {
          frame = JSON.parse(ev.data);
        } catch {
          return;
        }
        const pending = this.pendingRPC.get(frame.seq);
        if (!pending) return;

        if (frame.t === 'res_head') {
          const status = frame.status || 200;
          pending.cb.onHead(status, frame.headers || {});
          if (status === 204 || status === 304) {
            this.pendingRPC.delete(frame.seq);
          }
        } else if (frame.t === 'res_end') {
          this.lastResponseAt = Date.now();
          this.pendingRPC.delete(frame.seq);
          pending.cb.onEnd();
        } else if (frame.t === 'res_err') {
          this.pendingRPC.delete(frame.seq);
          pending.cb.onError(frame.error || 'P2P RPC error');
        }
        return;
      }

      // Binary chunk frame: [0x10][4-byte big-endian seq][payload...]
      if (ev.data instanceof ArrayBuffer && ev.data.byteLength >= 5) {
        const bytes = new Uint8Array(ev.data);
        if (bytes[0] !== RPC_CHUNK_MAGIC) return;
        const view = new DataView(ev.data);
        const seq = view.getUint32(1, false);
        const pending = this.pendingRPC.get(seq);
        if (pending) {
          pending.cb.onChunk(bytes.subarray(5));
        }
      }
    };
  }

  public rawRPC(
    method: string,
    path: string,
    headers: Record<string, string>,
    bodyBytes: Uint8Array,
    cb: RawRPCCallbacks,
  ): () => void {
    const parent = getParentP2PBridge();
    if (parent) {
      return parent.rawRPC(method, path, headers, bodyBytes, cb);
    }

    if (this.sharedConnection) {
      this.keepServiceWorkerWarm();
      let finished = false;
      let cancelRemote = () => {};
      const finish = () => { finished = true; this.sharedCalls.delete(retire); };
      const retire = () => {
        if (finished) return;
        finish(); cancelRemote(); cb.onError('P2P session disconnected');
      };
      this.sharedCalls.add(retire);
      cancelRemote = this.sharedConnection.rawRPC(method, path, headers, bodyBytes, {
        onHead: (status, headers) => { if (!finished) cb.onHead(status, headers); },
        onChunk: bytes => { if (!finished) cb.onChunk(bytes); },
        onEnd: () => { if (!finished) { finish(); cb.onEnd(); } },
        onError: message => { if (!finished) { finish(); cb.onError(message); } },
      });
      return () => { if (!finished) { finish(); cancelRemote(); } };
    }

    const dc = this.rpcChannel;
    if (!dc || dc.readyState !== 'open') {
      cb.onError('P2P DataChannel is not open');
      return () => {};
    }
    this.keepServiceWorkerWarm();

    const seq = this.seqCounter++;
    // A suspended mobile peer may still report "open" without delivering frames.
    // Bound the response-head wait, including manifest and authentication requests.
    const headTimer = window.setTimeout(() => {
      const call = this.pendingRPC.get(seq);
      if (!call) return;
      this.pendingRPC.delete(seq);
      try {
        dc.send(JSON.stringify({ t: 'req_abort', seq }));
      } catch {}
      call.cb.onError('P2P request timed out');
    }, 120_000);
    this.pendingRPC.set(seq, {
      cb: {
        onHead: (status, headers) => {
          window.clearTimeout(headTimer);
          cb.onHead(status, headers);
        },
        onChunk: cb.onChunk,
        onEnd: () => {
          window.clearTimeout(headTimer);
          cb.onEnd();
        },
        onError: (message) => {
          window.clearTimeout(headTimer);
          cb.onError(message);
        },
      },
    });

    void (async () => {
      try {
        if (bodyBytes.length <= UPLOAD_SLICE_BYTES) {
          dc.send(
            JSON.stringify({
              t: 'req',
              seq,
              method,
              path,
              headers,
              body_b64: bodyBytes.length > 0 ? bytesToBase64(bodyBytes) : '',
              has_more: false,
            }),
          );
        } else {
          const first = bodyBytes.subarray(0, UPLOAD_SLICE_BYTES);
          dc.send(
            JSON.stringify({
              t: 'req',
              seq,
              method,
              path,
              headers,
              body_b64: bytesToBase64(first),
              has_more: true,
            }),
          );
          for (
            let offset = UPLOAD_SLICE_BYTES;
            offset < bodyBytes.length;
            offset += UPLOAD_SLICE_BYTES
          ) {
            while (dc.bufferedAmount > 512 * 1024) {
              await new Promise((resolve) => window.setTimeout(resolve, 20));
              if (!this.pendingRPC.has(seq)) return;
              if (dc.readyState !== 'open') throw new Error('Remote upload disconnected');
            }
            if (!this.pendingRPC.has(seq)) return;
            const slice = bodyBytes.subarray(offset, offset + UPLOAD_SLICE_BYTES);
            const hasMore = offset + UPLOAD_SLICE_BYTES < bodyBytes.length;
            dc.send(
              JSON.stringify({
                t: 'req_chunk',
                seq,
                body_b64: bytesToBase64(slice),
                has_more: hasMore,
              }),
            );
          }
        }
      } catch (err) {
        window.clearTimeout(headTimer);
        this.pendingRPC.delete(seq);
        cb.onError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      window.clearTimeout(headTimer);
      if (this.pendingRPC.has(seq)) {
        this.pendingRPC.delete(seq);
        try {
          dc.send(JSON.stringify({ t: 'req_abort', seq }));
        } catch {}
      }
    };
  }

  public createRawDataChannel(label: string): RTCDataChannel | null {
    const parent = getParentP2PBridge();
    if (parent) {
      return parent.createRawDataChannel(label);
    }
    if (this.sharedConnection) {
      const channel = this.sharedConnection.createRawDataChannel(label);
      if (channel) this.sharedChannels.add(channel);
      return channel;
    }
    if (this.relay) return this.relay.createChannel(label);
    if (!this.pc) return null;
    return this.pc.createDataChannel(label, { ordered: true });
  }

  public async fetchOverP2P(path: string, init?: RequestInit): Promise<Response> {
    if (!this.isActive()) {
      throw new Error('P2P DataChannel is not open');
    }

    const normalizedReq = new Request(
      `http://127.0.0.1${path.startsWith('/') ? path : '/' + path}`,
      {
        method: init?.method || 'GET',
        headers: init?.headers,
        body: init?.body,
      },
    );

    const headers: Record<string, string> = {};
    normalizedReq.headers.forEach((v, k) => {
      headers[k] = v;
    });

    let bodyBytes = new Uint8Array(0);
    if (
      init?.body !== undefined &&
      init?.body !== null &&
      normalizedReq.method !== 'GET' &&
      normalizedReq.method !== 'HEAD'
    ) {
      bodyBytes = new Uint8Array(await normalizedReq.arrayBuffer());
    }

    return new Promise<Response>((resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }

      let headResolved = false;
      let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null;

      const cancelRPC = this.rawRPC(normalizedReq.method, path, headers, bodyBytes, {
        onHead: (status, resHeaders) => {
          const nullBodyStatus = status === 204 || status === 304;
          const bodyStream = nullBodyStatus
            ? null
            : new ReadableStream<Uint8Array>({
                start(controller) {
                  streamCtrl = controller;
                },
              });
          headResolved = true;
          resolve(
            new Response(bodyStream, {
              status,
              headers: resHeaders,
            }),
          );
        },
        onChunk: (chunk) => {
          if (streamCtrl) {
            // Clone into this window's Uint8Array constructor for cross-realm ReadableStream safety
            const localCopy = new Uint8Array(chunk.byteLength);
            localCopy.set(chunk);
            streamCtrl.enqueue(localCopy);
          }
        },
        onEnd: () => {
          try {
            streamCtrl?.close();
          } catch {}
        },
        onError: (msg) => {
          const err = new Error(msg);
          if (!headResolved) {
            reject(err);
          } else {
            try {
              streamCtrl?.error(err);
            } catch {}
          }
        },
      });

      if (init?.signal) {
        init.signal.addEventListener(
          'abort',
          () => {
            cancelRPC();
            if (!headResolved) {
              reject(new DOMException('Aborted', 'AbortError'));
            } else {
              try {
                streamCtrl?.error(new DOMException('Aborted', 'AbortError'));
              } catch {}
            }
          },
          { once: true },
        );
      }
    });
  }

  public openRealtimeSocket(urlOrPath: string): WebSocket {
    if (!this.isActive()) {
      if (this.getState().host) throw new Error('P2P connection is recovering');
      return new WebSocket(urlOrPath);
    }
    let pathAndQuery = urlOrPath;
    if (/^wss?:\/\//i.test(urlOrPath)) {
      const u = new URL(urlOrPath);
      pathAndQuery = u.pathname + u.search;
    }
    const dc = this.createRawDataChannel(`tako-ws:${pathAndQuery}`);
    if (!dc) {
      return new WebSocket(urlOrPath);
    }
    return new VirtualP2PWebSocket(dc) as unknown as WebSocket;
  }
}

export const p2pSession = new P2PSessionController();

if (typeof window !== 'undefined' && !getParentP2PBridge()) {
  window.__TAKO_P2P_HOST_BRIDGE__ = p2pSession;
}

export function takoFetch(path: string, init?: RequestInit): Promise<Response> {
  if ((p2pSession.isActive() || p2pSession.getState().host) && path.startsWith('/api/v1/')) {
    return p2pSession.fetchOverP2P(path, init);
  }
  return window.fetch(path, init);
}

export function openTakoRealtimeSocket(url: string): WebSocket {
  return p2pSession.openRealtimeSocket(url);
}
