import { normalizeRelaySettings, type RelaySettings } from './relaySettings';
// Encrypted, ordered logical channels over the already authenticated Hub socket.
// The Hub sees routing metadata and ciphertext, never RPC/terminal contents.
export interface RelayEnvelope {
  type: string;
  session_id?: string;
  public_key?: string;
  nonce?: string;
  signature?: string;
  flow_control?: string;
  counter?: number;
  payload?: string;
}
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_RECORD = 96 * 1024;
const MAX_FRAME_BYTES = 128 * 1024;
// Decryption bursts are independent of the outbound queue. Allow a bounded
// large-transfer burst without treating normal socket delivery as send congestion.
const MAX_RECEIVE_QUEUE_BYTES = 64 * 1024 * 1024;
const AAD = encoder.encode('tako-relay-v1');

function bytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
function base64(value: Uint8Array, url = false): string {
  let binary = '';
  for (let i = 0; i < value.length; i += 8192)
    binary += String.fromCharCode(...value.subarray(i, i + 8192));
  const result = btoa(binary);
  return url ? result.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : result;
}
function nonce(counter: number): Uint8Array<ArrayBuffer> {
  const value = new Uint8Array(12);
  new DataView(value.buffer).setBigUint64(4, BigInt(counter), false);
  return value;
}

export async function createRelayHandshake(hostID: string, sessionID: string, pinnedKey: string) {
  if (!pinnedKey || !crypto.subtle)
    throw new Error('Encrypted relay requires a verified host key and WebCrypto');
  const signing = await crypto.subtle.importKey(
    'raw',
    bytes(pinnedKey),
    { name: 'Ed25519' },
    false,
    ['verify'],
  );
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const clientPublic = base64(
    new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
    true,
  );
  const challenge = base64(crypto.getRandomValues(new Uint8Array(32)), true);
  return {
    offer: {
      type: 'relay.offer',
      flow_control: 'socket-v1',
      public_key: clientPublic,
      nonce: challenge,
    } satisfies RelayEnvelope,
    async accept(answer: RelayEnvelope) {
      if (!answer.public_key || !answer.signature) throw new Error('Relay handshake is unsigned');
      if (answer.flow_control !== 'socket-v1')
        throw new Error('Unsupported relay flow control');
      const transcript = `tako-relay-v1\n${hostID}\n${sessionID}\n${clientPublic}\n${challenge}\n${answer.public_key}\nsocket-v1`;
      if (
        !(await crypto.subtle.verify(
          'Ed25519',
          signing,
          bytes(answer.signature),
          encoder.encode(transcript),
        ))
      )
        throw new Error('Relay host signature verification failed');
      const remote = await crypto.subtle.importKey(
        'raw',
        bytes(answer.public_key),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        [],
      );
      const shared = await crypto.subtle.deriveBits(
        { name: 'ECDH', public: remote },
        pair.privateKey,
        256,
      );
      const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
      const salt = await crypto.subtle.digest('SHA-256', encoder.encode(transcript));
      const key = (label: string) =>
        crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(label) },
          material,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        );
      const tx = await key('tako-relay-client-tx-v1'),
        rx = await key('tako-relay-host-tx-v1');
      let txCounter = 0,
        rxCounter = 0;
      return {
        async seal(plain: Uint8Array): Promise<RelayEnvelope> {
          if (plain.length > MAX_FRAME_BYTES || txCounter >= Number.MAX_SAFE_INTEGER)
            throw new Error('Relay frame limit exceeded');
          const counter = ++txCounter;
          const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: nonce(counter), additionalData: AAD },
            tx,
            plain as Uint8Array<ArrayBuffer>,
          );
          return { type: 'relay.data', counter, payload: base64(new Uint8Array(encrypted)) };
        },
        async open(frame: RelayEnvelope) {
          if (
            !Number.isSafeInteger(frame.counter) ||
            frame.counter !== rxCounter + 1 ||
            !frame.payload ||
            frame.payload.length > 175000
          )
            throw new Error('Invalid relay counter or size');
          const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: nonce(frame.counter), additionalData: AAD },
            rx,
            bytes(frame.payload),
          );
          rxCounter = frame.counter;
          return new Uint8Array(plain);
        },
      };
    },
  };
}

// Send directly while the native socket has room. The timer is armed only
// after congestion, rather than delaying healthy traffic or waiting for an ACK.
export function relaySocketSender(
  socket: Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'send'>,
  policy?: RelaySettings,
  isCurrent: () => boolean = () => true,
) {
  const softCap = Math.min(8, normalizeRelaySettings(policy).queue_limit_mib) * 1024 * 1024;
  return async (frame: RelayEnvelope) => {
    const deadline = Date.now() + 8000;
    while (true) {
      if (!isCurrent() || socket.readyState !== 1)
        throw new Error('Relay socket disconnected');
      if (!(socket.bufferedAmount > softCap)) break;
      if (Date.now() >= deadline) throw new Error('Relay socket is congested');
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    socket.send(JSON.stringify(frame));
  };
}

type RelayCipher = Awaited<ReturnType<Awaited<ReturnType<typeof createRelayHandshake>>['accept']>>;
class RelayChannel {
  readyState: RTCDataChannelState = 'connecting';
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(
    readonly owner: RelayTransport,
    readonly id: number,
    readonly label: string,
  ) {}
  get bufferedAmount() {
    return this.owner.bufferedAmount;
  }
  send(data: string | ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== 'open') throw new Error('Relay channel is not open');
    this.owner.queue(
      typeof data === 'string' ? 2 : 3,
      this.id,
      typeof data === 'string' ? encoder.encode(data)
        : data instanceof ArrayBuffer ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
  }

  close() {
    if (this.readyState === 'closed') return;
    this.owner.queue(4, this.id, new Uint8Array());
    this.finish();
  }
  finish() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.owner.channels.delete(this.id);
    this.onclose?.(new Event('close'));
  }
}

export class RelayTransport {
  readonly channels = new Map<number, RelayChannel>();
  bufferedAmount = 0;
  private nextID = 1;
  private pending: Uint8Array[] = [];
  private flushing = false;
  private closed = false;
  private receiving = Promise.resolve();
  private receivingBytes = 0;
  private receivingFrames = 0;
  private policy: RelaySettings;
  constructor(
    private cipher: RelayCipher,
    private send: (frame: RelayEnvelope) => void | Promise<void>,
    private onFailure: (error: Error) => void,
    policy?: RelaySettings,
  ) {
    this.policy = normalizeRelaySettings(policy);
  }
  createChannel(label: string): RTCDataChannel {
    if (this.closed || this.channels.size >= 32) throw new Error('Relay channel limit');
    const channel = new RelayChannel(this, this.nextID++, label);
    this.channels.set(channel.id, channel);
    this.queue(1, channel.id, encoder.encode(label));
    return channel as unknown as RTCDataChannel;
  }
  queue(kind: number, id: number, payload: Uint8Array) {
    if (this.closed) throw new Error('Relay is closed');
    if (
      payload.length > MAX_RECORD ||
      this.bufferedAmount + payload.length + 9 > this.policy.queue_limit_mib * 1024 * 1024 ||
      this.pending.length >= 4096
    ) {
      const error = new Error('Relay queue limit exceeded');
      this.fail(error);
      throw error;
    }
    const record = new Uint8Array(9 + payload.length);
    record[0] = kind;
    const view = new DataView(record.buffer);
    view.setUint32(1, id, false);
    view.setUint32(5, payload.length, false);
    record.set(payload, 9);
    this.pending.push(record);
    this.bufferedAmount += record.length;
    void this.flush();
  }
  private async flush() {
    if (this.flushing || this.closed) return;
    this.flushing = true;
    try {
      while (this.pending.length && !this.closed) {
        const record = this.pending.shift()!;
        const envelope = await this.cipher.seal(record);
        if (this.closed) return;
        await this.send(envelope);
        if (this.closed) return;
        this.bufferedAmount -= record.length;
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.flushing = false;
    }
  }
  receive(frame: RelayEnvelope) {
    if (this.closed) return;
    if (frame.type !== 'relay.data') {
      this.fail(new Error('Unsupported relay frame'));
      return;
    }
    const size = frame.payload?.length || 0;
    if (size > 175000 || this.receivingBytes + size > MAX_RECEIVE_QUEUE_BYTES || this.receivingFrames >= 4096) {
      this.fail(new Error('Relay receive queue limit exceeded'));
      return;
    }
    this.receivingBytes += size;
    this.receivingFrames++;
    this.receiving = this.receiving
      .then(async () => {
        if (this.closed) return;
        const plain = await this.cipher.open(frame);
        for (let offset = 0; offset < plain.length;) {
          if (plain.length - offset < 9) throw new Error('Short relay record');
          const view = new DataView(plain.buffer, plain.byteOffset + offset),
            kind = plain[offset],
            id = view.getUint32(1, false),
            size = view.getUint32(5, false);
          offset += 9;
          if (!id || size > MAX_RECORD || size > plain.length - offset)
            throw new Error('Invalid relay record');
          const payload = plain.slice(offset, offset + size);
          offset += size;
          const channel = this.channels.get(id);
          if (!channel) continue;
          if (kind === 5) {
            if (channel.readyState === 'connecting') {
              channel.readyState = 'open';
              channel.onopen?.(new Event('open'));
            }
          } else if (kind === 4) channel.finish();
          else if (kind === 2 || kind === 3)
            channel.onmessage?.(
              new MessageEvent('message', {
                data: kind === 2 ? decoder.decode(payload) : payload.buffer,
              }),
            );
          else throw new Error('Invalid relay record kind');
        }
      })
      .catch((error) => this.fail(error))
      .finally(() => {
        if (!this.closed) {
          this.receivingBytes -= size;
          this.receivingFrames--;
        }
      });
  }
  private fail(value: unknown) {
    if (this.closed) return;
    this.close();
    this.onFailure(value instanceof Error ? value : new Error(String(value)));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending = [];
    this.receivingBytes = 0;
    this.receivingFrames = 0;
    this.bufferedAmount = 0;
    for (const channel of [...this.channels.values()]) channel.finish();
  }
}
