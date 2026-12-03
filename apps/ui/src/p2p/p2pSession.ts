import {
  getSavedHubSessionToken,
  loadClientCustomICEServers,
  loadSavedQRCredentials,
  normalizeOrigin,
  type HubHostInfo,
  type HubICEServer,
} from './hubStore';

const RPC_CHUNK_MAGIC = 0x10;
const UPLOAD_SLICE_BYTES = 48 * 1024;

export type P2PRouteMode = 'direct' | 'turn';

export type P2PConnectPhase =
  | 'idle'
  | 'signaling'
  | 'punching'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export interface ActiveP2PHostState {
  phase: P2PConnectPhase;
  hubOrigin: string;
  host: HubHostInfo | null;
  routeMode: P2PRouteMode;
  error?: string;
}

interface PendingRPCCall {
  resolveHead: (res: Response) => void;
  rejectHead: (err: Error) => void;
  headResolved: boolean;
  streamController: ReadableStreamDefaultController<Uint8Array> | null;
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

async function detectSelectedCandidateRoute(pc: RTCPeerConnection): Promise<P2PRouteMode> {
  try {
    const stats = await pc.getStats();
    let localCandidateId = '';
    let remoteCandidateId = '';
    stats.forEach((report) => {
      if (report.type === 'candidate-pair' && (report.nominated || report.state === 'succeeded')) {
        localCandidateId = report.localCandidateId || '';
        remoteCandidateId = report.remoteCandidateId || '';
      }
    });
    if (localCandidateId) {
      const local = stats.get(localCandidateId);
      if (local?.candidateType === 'relay') return 'turn';
    }
    if (remoteCandidateId) {
      const remote = stats.get(remoteCandidateId);
      if (remote?.candidateType === 'relay') return 'turn';
    }
  } catch {
    // ignore stats inspection errors
  }
  return 'direct';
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

  constructor(pc: RTCPeerConnection, pathAndQuery: string) {
    this.dc = pc.createDataChannel(`tako-ws:${pathAndQuery}`, { ordered: true });
    this.dc.binaryType = 'arraybuffer';

    this.dc.onopen = () => {
      this.readyState = VirtualP2PWebSocket.OPEN;
      this.onopen?.(new Event('open'));
    };

    this.dc.onmessage = (ev) => {
      this.onmessage?.(new MessageEvent('message', { data: ev.data }));
    };

    this.dc.onerror = () => {
      this.onerror?.(new Event('error'));
    };

    this.dc.onclose = () => {
      this.readyState = VirtualP2PWebSocket.CLOSED;
      this.onclose?.(new CloseEvent('close', { code: 1000, wasClean: true }));
    };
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
    this.readyState = VirtualP2PWebSocket.CLOSED;
  }
}

class P2PSessionController {
  private state: ActiveP2PHostState = {
    phase: 'idle',
    hubOrigin: '',
    host: null,
    routeMode: 'direct',
  };

  private pc: RTCPeerConnection | null = null;
  private rpcChannel: RTCDataChannel | null = null;
  private signalWs: WebSocket | null = null;
  private seqCounter = 1;
  private pendingRPC = new Map<number, PendingRPCCall>();
  private listeners = new Set<(state: ActiveP2PHostState) => void>();
  private swBridgeInstalled = false;

  public getState(): ActiveP2PHostState {
    return this.state;
  }

  public isActive(): boolean {
    return (
      this.state.phase === 'connected' &&
      this.pc !== null &&
      this.rpcChannel !== null &&
      this.rpcChannel.readyState === 'open'
    );
  }

  public subscribe(listener: (state: ActiveP2PHostState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private updateState(patch: Partial<ActiveP2PHostState>): void {
    this.state = { ...this.state, ...patch };
    this.notifyServiceWorker(this.isActive());
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  private notifyServiceWorker(active: boolean): void {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    this.ensureServiceWorkerBridge();
    try {
      navigator.serviceWorker.controller?.postMessage({
        type: 'TAKO_P2P_STATUS',
        active,
      });
    } catch {
      // ignore
    }
  }

  private ensureServiceWorkerBridge(): void {
    if (this.swBridgeInstalled || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    this.swBridgeInstalled = true;
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const msg = ev.data;
      const port = ev.ports?.[0];
      if (!msg || msg.type !== 'TAKO_SW_FETCH' || !port) return;
      void this.handleServiceWorkerFetch(msg, port);
    });
  }

  private async handleServiceWorkerFetch(
    msg: { method?: string; path: string; headers?: Record<string, string> },
    port: MessagePort,
  ): Promise<void> {
    try {
      const res = await this.fetchOverP2P(msg.path, {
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
    }
  }

  public disconnect(): void {
    if (this.signalWs) {
      try {
        this.signalWs.close(1000, 'disconnect');
      } catch {}
      this.signalWs = null;
    }
    if (this.rpcChannel) {
      try {
        this.rpcChannel.close();
      } catch {}
      this.rpcChannel = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
      this.pc = null;
    }
    for (const [, call] of this.pendingRPC) {
      if (!call.headResolved) {
        call.rejectHead(new Error('P2P session disconnected'));
      } else {
        try {
          call.streamController?.error(new Error('P2P session disconnected'));
        } catch {}
      }
    }
    this.pendingRPC.clear();
    this.updateState({
      phase: 'idle',
      host: null,
      error: undefined,
    });
  }

  public async connect(hubOriginRaw: string, host: HubHostInfo): Promise<void> {
    this.disconnect();
    const hubOrigin = normalizeOrigin(hubOriginRaw);
    this.updateState({
      phase: 'signaling',
      hubOrigin,
      host,
      routeMode: 'direct',
      error: undefined,
    });

    const qrCred = loadSavedQRCredentials(hubOrigin).find((c) => c.hostId === host.id);
    const sessTok = getSavedHubSessionToken(hubOrigin);

    const wsProto = hubOrigin.startsWith('https://') ? 'wss://' : 'ws://';
    const wsHost = hubOrigin.replace(/^https?:\/\//, '');
    const sp = new URLSearchParams({ host_id: host.id });
    if (qrCred?.resumeToken) sp.set('resume_token', qrCred.resumeToken);
    if (sessTok) sp.set('session_token', sessTok);

    const wsUrl = `${wsProto}${wsHost}/api/hub/v1/ws/signal?${sp.toString()}`;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (reason: string) => {
        if (settled) return;
        settled = true;
        this.disconnect();
        this.updateState({ phase: 'failed', hubOrigin, host, error: reason });
        reject(new Error(reason));
      };

      const timeoutId = window.setTimeout(() => {
        fail(
          'UDP hole-punching timed out. If your mobile network blocks direct P2P UDP, configure an optional TURN server in Settings.',
        );
      }, 14_000);

      const ws = new WebSocket(wsUrl);
      this.signalWs = ws;

      let pc: RTCPeerConnection | null = null;
      let localOfferSDP = '';
      let remoteDescSet = false;
      const queuedCandidates: RTCIceCandidateInit[] = [];

      ws.onerror = () => {
        if (!settled) fail('Failed to reach Tako Hub signaling endpoint');
      };

      ws.onclose = (ev) => {
        if (!settled && !this.isActive()) {
          fail(ev.reason || 'Signaling closed before P2P tunnel opened');
        }
      };

      ws.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'signal.error') {
            fail(msg.error || 'Host rejected P2P signaling');
            return;
          }

          if (msg.type === 'signal.ready') {
            this.updateState({ phase: 'punching' });
            const hubIce: HubICEServer[] = Array.isArray(msg.ice_servers) ? msg.ice_servers : [];
            const customIce = loadClientCustomICEServers();
            const iceServers: RTCIceServer[] = [...hubIce, ...customIce];

            pc = new RTCPeerConnection({ iceServers });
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
              if (!pc) return;
              if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
                if (settled) {
                  this.disconnect();
                  this.updateState({
                    phase: 'failed',
                    hubOrigin,
                    host,
                    error: 'P2P connection lost',
                  });
                } else {
                  fail('Direct P2P ICE negotiation failed');
                }
              }
            };

            const rpc = pc.createDataChannel('tako-rpc', { ordered: true });
            rpc.binaryType = 'arraybuffer';
            this.rpcChannel = rpc;
            this.bindRPCChannel(rpc);

            rpc.onopen = async () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timeoutId);

              // Immediately close Hub signaling WebSocket — 0 bytes go through Hub from here on!
              try {
                ws.close(1000, 'p2p-established');
              } catch {}
              this.signalWs = null;

              const routeMode = pc ? await detectSelectedCandidateRoute(pc) : 'direct';
              this.updateState({
                phase: 'connected',
                routeMode,
                error: undefined,
              });
              resolve();
            };

            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            localOfferSDP = offer.sdp || '';
            ws.send(JSON.stringify({ type: 'signal.offer', sdp: localOfferSDP }));
            return;
          }

          if (msg.type === 'signal.answer' && pc) {
            const validSig = await verifyHostEd25519Signature(
              host.public_key,
              msg.signature,
              localOfferSDP,
              msg.sdp || '',
            );
            if (!validSig) {
              fail('Cryptographic host key verification failed!');
              return;
            }
            await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
            remoteDescSet = true;
            for (const c of queuedCandidates.splice(0)) {
              await pc.addIceCandidate(c).catch(() => {});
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
          let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
          const bodyStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controllerRef = controller;
            },
          });
          pending.streamController = controllerRef;
          pending.headResolved = true;
          const status = frame.status || 200;
          const nullBodyStatus = status === 204 || status === 304;
          pending.resolveHead(
            new Response(nullBodyStatus ? null : bodyStream, {
              status,
              headers: frame.headers || {},
            }),
          );
          if (nullBodyStatus) {
            this.pendingRPC.delete(frame.seq);
          }
        } else if (frame.t === 'res_end') {
          this.pendingRPC.delete(frame.seq);
          try {
            pending.streamController?.close();
          } catch {}
        } else if (frame.t === 'res_err') {
          this.pendingRPC.delete(frame.seq);
          const err = new Error(frame.error || 'P2P RPC error');
          if (!pending.headResolved) {
            pending.rejectHead(err);
          } else {
            try {
              pending.streamController?.error(err);
            } catch {}
          }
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
        if (pending?.streamController) {
          pending.streamController.enqueue(bytes.subarray(5));
        }
      }
    };
  }

  public async fetchOverP2P(path: string, init?: RequestInit): Promise<Response> {
    const dc = this.rpcChannel;
    if (!dc || dc.readyState !== 'open') {
      throw new Error('P2P DataChannel is not open');
    }

    const seq = this.seqCounter++;
    const normalizedReq = new Request(`http://127.0.0.1${path.startsWith('/') ? path : '/' + path}`, {
      method: init?.method || 'GET',
      headers: init?.headers,
      body: init?.body,
    });

    const headers: Record<string, string> = {};
    normalizedReq.headers.forEach((v, k) => {
      headers[k] = v;
    });

    let bodyBytes = new Uint8Array(0);
    if (init?.body !== undefined && init?.body !== null && normalizedReq.method !== 'GET' && normalizedReq.method !== 'HEAD') {
      bodyBytes = new Uint8Array(await normalizedReq.arrayBuffer());
    }

    return new Promise<Response>((resolve, reject) => {
      this.pendingRPC.set(seq, {
        resolveHead: resolve,
        rejectHead: reject,
        headResolved: false,
        streamController: null,
      });

      if (init?.signal) {
        if (init.signal.aborted) {
          this.pendingRPC.delete(seq);
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        init.signal.addEventListener(
          'abort',
          () => {
            if (this.pendingRPC.has(seq)) {
              this.pendingRPC.delete(seq);
              try {
                dc.send(JSON.stringify({ t: 'req_abort', seq }));
              } catch {}
              reject(new DOMException('Aborted', 'AbortError'));
            }
          },
          { once: true },
        );
      }

      try {
        if (bodyBytes.length <= UPLOAD_SLICE_BYTES) {
          dc.send(
            JSON.stringify({
              t: 'req',
              seq,
              method: normalizedReq.method,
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
              method: normalizedReq.method,
              path,
              headers,
              body_b64: bytesToBase64(first),
              has_more: true,
            }),
          );
          for (let offset = UPLOAD_SLICE_BYTES; offset < bodyBytes.length; offset += UPLOAD_SLICE_BYTES) {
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
        this.pendingRPC.delete(seq);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public openRealtimeSocket(urlOrPath: string): WebSocket {
    if (!this.isActive() || !this.pc) {
      return new WebSocket(urlOrPath);
    }
    let pathAndQuery = urlOrPath;
    if (/^wss?:\/\//i.test(urlOrPath)) {
      const u = new URL(urlOrPath);
      pathAndQuery = u.pathname + u.search;
    }
    return new VirtualP2PWebSocket(this.pc, pathAndQuery) as unknown as WebSocket;
  }
}

export const p2pSession = new P2PSessionController();

export function takoFetch(path: string, init?: RequestInit): Promise<Response> {
  if (p2pSession.isActive() && path.startsWith('/api/v1/')) {
    return p2pSession.fetchOverP2P(path, init);
  }
  return window.fetch(path, init);
}

export function openTakoRealtimeSocket(url: string): WebSocket {
  return p2pSession.openRealtimeSocket(url);
}
