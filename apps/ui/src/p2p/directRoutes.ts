import { createRelayHandshake, RelayTransport, type RelayEnvelope } from './relayTransport';
import type { RelaySettings } from './relaySettings';

export interface DirectConnection {
  socket: WebSocket;
  transport: RelayTransport;
  rpc: RTCDataChannel;
  kind: 'lan' | 'tailscale';
  onLost?: () => void;
}
interface Candidate {
  url: string;
  kind: 'lan' | 'tailscale';
  ticket: string;
}
const decode64 = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function allowedDirectURL(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash) return false;
    if (u.protocol === 'wss:' && u.hostname.endsWith('.ts.net'))
      return u.pathname.endsWith('/tako-route');
    if (u.protocol !== 'ws:' || u.pathname !== '/tako-route') return false;
    const parts = u.hostname.split('.').map(Number);
    if (parts.length !== 4 || parts.some((v) => !Number.isInteger(v) || v < 0 || v > 255))
      return false;
    return (
      parts[0] === 10 ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    );
  } catch {
    return false;
  }
}

// Candidate grants contain no Hub resume token. The PC signs the endpoint list
// and binds every one-use ticket to this handshake's ephemeral client key.
export async function createDirectAttempt(
  hostID: string,
  sessionID: string,
  pinnedKey: string,
  policy: RelaySettings,
  onReady: (connection: DirectConnection) => void,
) {
  const handshake = await createRelayHandshake(hostID, sessionID, pinnedKey);
  const sockets = new Set<WebSocket>();
  const fallbackTimers = new Set<ReturnType<typeof setTimeout>>();
  let cancelled = false,
    answerAccepted = false,
    winner: DirectConnection | undefined;
  const cancel = () => {
    cancelled = true;
    for (const timer of fallbackTimers) clearTimeout(timer);
    fallbackTimers.clear();
    for (const socket of sockets) {
      try {
        socket.close();
      } catch {}
    }
  };
  const accept = async (answer: RelayEnvelope) => {
    if (
      cancelled ||
      winner ||
      answerAccepted ||
      typeof answer.payload !== 'string' ||
      answer.payload.length > 16384 ||
      !answer.signature
    )
      return;
    const transcript = `tako-routes-v1\n${hostID}\n${sessionID}\n${handshake.offer.public_key}\n${handshake.offer.nonce}\n${answer.payload}`;
    const key = await crypto.subtle.importKey(
      'raw',
      decode64(pinnedKey),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    if (
      !(await crypto.subtle.verify(
        'Ed25519',
        key,
        decode64(answer.signature),
        new TextEncoder().encode(transcript),
      ))
    )
      return;
    const candidates: Candidate[] = JSON.parse(answer.payload);
    if (!Array.isArray(candidates) || candidates.length > 8 || cancelled) return;
    answerAccepted = true;
    const openCandidate = (candidate: Candidate) => {
      if (cancelled || winner) return;
      if (
        !allowedDirectURL(candidate.url) ||
        !['lan', 'tailscale'].includes(candidate.kind) ||
        !/^[A-Za-z0-9_-]{43}$/.test(candidate.ticket)
      )
        return;
      let socket: WebSocket;
      try {
        // New Chromium can request local-network access explicitly (including
        // Tailscale's CGNAT addresses). Older engines reject the options overload.
        if (candidate.url.startsWith('ws:')) {
          try {
            socket = Reflect.construct(WebSocket, [
              candidate.url,
              { targetAddressSpace: 'local' },
            ]) as WebSocket;
          } catch {
            socket = new WebSocket(candidate.url);
          }
        } else socket = new WebSocket(candidate.url);
      } catch {
        return;
      }
      sockets.add(socket);
      let connection: DirectConnection | undefined, transport: RelayTransport | undefined;
      let closed = false,
        opening = false;
      const timer = setTimeout(() => stop(), 2500);
      const stop = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        transport?.close();
        try {
          socket.close();
        } catch {}
        sockets.delete(socket);
        if (winner === connection) connection?.onLost?.();
      };
      socket.onclose = socket.onerror = () => stop();
      socket.onopen = () => {
        if (closed || cancelled || winner) {
          try {
            socket.close();
          } catch {}
          stop();
          return;
        }
        socket.send(
          JSON.stringify({
            ...handshake.offer,
            type: 'route.open',
            session_id: sessionID,
            payload: candidate.ticket,
          }),
        );
      };
      socket.onmessage = async (event) => {
        if (closed || cancelled) return;
        try {
          const frame = JSON.parse(String(event.data));
          if (transport) {
            transport.receive(frame);
            return;
          }
          if (frame.type !== 'relay.answer' || opening) return;
          opening = true;
          const cipher = await handshake.accept(frame);
          if (cancelled || winner || closed) {
            stop();
            return;
          }
          transport = new RelayTransport(
            cipher,
            (value) => {
              if (socket.readyState !== WebSocket.OPEN) throw Error('Direct route closed');
              socket.send(JSON.stringify(value));
            },
            () => stop(),
            { ...policy, batch_ms: 0 },
          );
          const rpc = transport.createChannel('tako-rpc');
          connection = { socket, transport, rpc, kind: candidate.kind };
          let status = 0,
            body = new Uint8Array();
          rpc.onopen = () =>
            rpc.send(
              JSON.stringify({
                t: 'req',
                seq: 1,
                method: 'GET',
                path: '/api/v1/health',
                headers: {},
                body_b64: '',
                has_more: false,
              }),
            );
          rpc.onmessage = (message) => {
            try {
              if (typeof message.data === 'string') {
                const reply = JSON.parse(message.data);
                if (reply.seq !== 1) return;
                if (reply.t === 'res_head') status = reply.status;
                if (reply.t === 'res_err') {
                  stop();
                  return;
                }
                if (reply.t === 'res_end') {
                  if (
                    status !== 200 ||
                    JSON.parse(new TextDecoder().decode(body)).status !== 'ok'
                  ) {
                    stop();
                    return;
                  }
                  if (cancelled || winner || closed) {
                    stop();
                    return;
                  }
                  clearTimeout(timer);
                  winner = connection;
                  for (const timer of fallbackTimers) clearTimeout(timer);
                  fallbackTimers.clear();
                  rpc.onmessage = null;
                  for (const other of sockets) {
                    if (other !== socket) {
                      try {
                        other.close();
                      } catch {}
                    }
                  }
                  onReady(connection!);
                }
              } else {
                const bytes = new Uint8Array(message.data);
                if (
                  bytes.length < 5 ||
                  bytes[0] !== 0x10 ||
                  new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, false) !== 1 ||
                  body.length + bytes.length > 8192
                ) {
                  stop();
                  return;
                }
                const merged = new Uint8Array(body.length + bytes.length - 5);
                merged.set(body);
                merged.set(bytes.subarray(5), body.length);
                body = merged;
              }
            } catch {
              stop();
            }
          };
        } catch {
          stop();
        }
      };
    };
    // Raw LAN / tailnet IPs get the first attempt. Existing HTTPS Serve is a
    // browser-compatibility fallback, never a prerequisite for the IP routes.
    for (const candidate of candidates) {
      if (candidate.url?.startsWith('wss:')) {
        const timer = setTimeout(() => {
          fallbackTimers.delete(timer);
          openCandidate(candidate);
        }, 250);
        fallbackTimers.add(timer);
      } else openCandidate(candidate);
    }
  };
  return { offer: { ...handshake.offer, type: 'route.offer', lease: true }, accept, cancel };
}
