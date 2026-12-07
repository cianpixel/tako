import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { webcrypto as crypto } from 'node:crypto';
import ts from 'typescript';
const { outputText } = ts.transpileModule(
  readFileSync(new URL('../src/p2p/relayTransport.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
);
const settingsSource = ts.transpileModule(
  readFileSync(new URL('../src/p2p/relaySettings.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
).outputText;
const settingsURL = `data:text/javascript;base64,${Buffer.from(settingsSource).toString('base64')}`;
const resolvedSource = outputText.replace("'./relaySettings'", JSON.stringify(settingsURL));
const { createRelayHandshake, RelayTransport } = await import(
  `data:text/javascript;base64,${Buffer.from(resolvedSource).toString('base64')}`
);
const encode = (value) => new TextEncoder().encode(value);
const b64 = (value) => Buffer.from(value).toString('base64url');

async function fixture(hostID = 'host', sessionID = 'session') {
  const signing = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const pinned = b64(await crypto.subtle.exportKey('raw', signing.publicKey));
  const client = await createRelayHandshake(hostID, sessionID, pinned);
  const ephemeral = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const publicKey = b64(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const transcript = `tako-relay-v1\n${hostID}\n${sessionID}\n${client.offer.public_key}\n${client.offer.nonce}\n${publicKey}`;
  const signature = b64(
    await crypto.subtle.sign('Ed25519', signing.privateKey, encode(transcript)),
  );
  const answer = { type: 'relay.answer', public_key: publicKey, signature };
  const remote = await crypto.subtle.importKey(
    'raw',
    Buffer.from(client.offer.public_key, 'base64url'),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: remote },
    ephemeral.privateKey,
    256,
  );
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: await crypto.subtle.digest('SHA-256', encode(transcript)),
      info: encode('tako-relay-host-tx-v1'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const seal = async (plain, counter = 1) => {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, BigInt(counter));
    return {
      type: 'relay.data',
      counter,
      payload: Buffer.from(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: encode('tako-relay-v1') },
          key,
          plain,
        ),
      ).toString('base64'),
    };
  };
  return { client, answer, seal };
}

test('relay requires a pinned host key and a valid signature', async () => {
  await assert.rejects(createRelayHandshake('h', 's', ''), /verified host key/);
  const f = await fixture();
  await assert.rejects(
    f.client.accept({ ...f.answer, signature: Buffer.alloc(64).toString('base64url') }),
    /signature verification/,
  );
  await assert.rejects(
    f.client.accept({ ...f.answer, public_key: Buffer.alloc(65).toString('base64url') }),
    /signature verification/,
  );
  await assert.rejects(f.client.accept({ ...f.answer, signature: undefined }), /unsigned/);
});
test('cipher rejects tampering and replay without advancing the receive counter', async () => {
  const f = await fixture(),
    cipher = await f.client.accept(f.answer),
    message = await f.seal(encode('terminal secret'));
  const changed = Buffer.from(message.payload, 'base64');
  changed[0] ^= 1;
  await assert.rejects(cipher.open({ ...message, payload: changed.toString('base64') }));
  assert.equal(new TextDecoder().decode(await cipher.open(message)), 'terminal secret');
  await assert.rejects(cipher.open(message), /counter/);
  await assert.rejects(cipher.open({ ...message, counter: 3 }), /counter/);
});
test('transport batches small messages and closes bounded queues', async () => {
  const f = await fixture(),
    cipher = await f.client.accept(f.answer);
  let sends = 0,
    failures = 0;
  const transport = new RelayTransport(
    cipher,
    () => {
      sends++;
    },
    () => failures++,
  );
  transport.createChannel('tako-rpc');
  for (let i = 0; i < 100; i++) transport.queue(2, 1, encode('small output'));
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(sends, 2, 'channel setup is immediate; small writes still batch together');
  assert.throws(() => transport.queue(2, 1, new Uint8Array(97 * 1024)), /queue limit/);
  assert.equal(failures, 1);
  assert.equal(transport.bufferedAmount, 0);
  assert.equal(transport.channels.size, 0);
});

const policy = {
  enabled: true,
  p2p_timeout_ms: 5000,
  batch_ms: 100,
  queue_limit_mib: 4,
  max_inflight: 8,
};
function passthroughCipher(onOpen = () => {}) {
  let counter = 0;
  return {
    seal: async (plain) => ({
      type: 'relay.data',
      counter: ++counter,
      payload: Buffer.from(plain).toString('base64'),
    }),
    open: async (frame) => {
      onOpen(frame.counter);
      return new Uint8Array(Buffer.from(frame.payload, 'base64'));
    },
  };
}

test('terminal input bypasses batching while preserving earlier queued records', async () => {
  const packets = [];
  const transport = new RelayTransport(
    passthroughCipher(),
    (frame) => packets.push(frame),
    (error) => {
      throw error;
    },
    policy,
  );
  const terminal = transport.createChannel('tako-ws:/api/v1/terminals/test/stream');
  await new Promise((resolve) => setTimeout(resolve, 0));
  terminal.readyState = 'open';
  transport.queue(2, terminal.id, encode('earlier'));
  terminal.send('key');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(packets.length, 2, 'input must flush before the 100ms batching timer');
  const batch = Buffer.from(packets[1].payload, 'base64');
  let offset = 0;
  const records = [];
  while (offset < batch.length) {
    const size = batch.readUInt32BE(offset + 5);
    records.push(batch.subarray(offset + 9, offset + 9 + size).toString());
    offset += 9 + size;
  }
  assert.deepEqual(records, ['earlier', 'key']);
  transport.close();
});

test('small RPC bursts are not stopped at eight packets on high-latency links', async (t) => {
  for (const rtt of [20, 120, 300]) {
    let delivered = 0, finish;
    const timers = [];
    const done = new Promise(resolve => finish = resolve);
    const sender = new RelayTransport(passthroughCipher(), frame => {
      timers.push(setTimeout(() => { if (++delivered === 64) finish(); }, rtt / 2));
    }, error => { throw error; }, {...policy, batch_ms: 0});
    const started = performance.now();
    for (let i = 0; i < 64; i++) sender.queue(2, 1, encode('small RPC fragment'));
    const timeout = setTimeout(() => finish(), 1500);
    await done;
    clearTimeout(timeout); timers.forEach(clearTimeout); sender.close();
    assert.equal(delivered, 64, 'small burst must fit byte budget before any ACK');
    t.diagnostic(`64 small packets, simulated RTT ${rtt}ms: ${Math.round(performance.now()-started)}ms one-way delivery, no ACK stall`);
  }
});

test('byte budget bounds bulk traffic and cumulative ACKs release only delivered credit', async () => {
  const packets = [];
  let failure;
  const transport = new RelayTransport(passthroughCipher(), frame => packets.push(frame), error => failure = error, {...policy, batch_ms: 0, max_inflight: 1});
  for (let i=0; i<3; i++) transport.queue(3, 1, new Uint8Array(40000));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(packets.length, 1, '64KiB budget holds the second 40KiB record');
  transport.receive({type:'relay.ack', counter:1});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(packets.length, 2);
  transport.receive({type:'relay.ack', counter:1});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(packets.length, 2, 'duplicate ACK cannot release later data');
  transport.receive({type:'relay.ack', counter:2});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(packets.length, 3);
  transport.receive({type:'relay.ack', counter:99});
  assert.match(failure.message, /Invalid relay delivery credit/);
  assert.equal(transport.bufferedAmount, 0);
});

test('Hub policy can disable batching and reduce the queue limit', async () => {
  const f = await fixture(),
    cipher = await f.client.accept(f.answer);
  let sends = 0;
  const transport = new RelayTransport(
    cipher,
    (frame) => {
      sends++;
      transport.receive({ type: 'relay.ack', counter: frame.counter });
    },
    () => {},
    { enabled: true, p2p_timeout_ms: 5000, batch_ms: 0, queue_limit_mib: 1, max_inflight: 2 },
  );
  transport.createChannel('tako-rpc');
  for (let i = 0; i < 20; i++) transport.queue(2, 1, encode('separate write'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(sends, 21);
  transport.close();
  const bounded = new RelayTransport(
    await f.client.accept(f.answer),
    () => {},
    () => {},
    { enabled: true, p2p_timeout_ms: 5000, batch_ms: 100, queue_limit_mib: 1, max_inflight: 2 },
  );
  for (let i = 0; i < 10; i++) bounded.queue(3, 1, new Uint8Array(96 * 1024));
  assert.throws(() => bounded.queue(3, 1, new Uint8Array(96 * 1024)), /queue limit/);
  bounded.close();
});


test('closing during an asynchronous send releases buffers without negative accounting', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const transport = new RelayTransport(passthroughCipher(), () => held, error => { throw error; }, {...policy, batch_ms: 0});
  transport.createChannel('tako-rpc');
  await new Promise(resolve => setTimeout(resolve, 0));
  transport.close(); release();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(transport.bufferedAmount, 0);
  assert.equal(transport.channels.size, 0);
});
