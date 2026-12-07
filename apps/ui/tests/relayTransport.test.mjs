import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { webcrypto as crypto } from 'node:crypto';
import ts from 'typescript';
const { outputText } = ts.transpileModule(
  readFileSync(new URL('../../../packages/remote/src/relayTransport.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
);
const settingsSource = ts.transpileModule(
  readFileSync(new URL('../../../packages/remote/src/relaySettings.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
).outputText;
const settingsURL = `data:text/javascript;base64,${Buffer.from(settingsSource).toString('base64')}`;
const resolvedSource = outputText.replace("'./relaySettings'", JSON.stringify(settingsURL));
const { createRelayHandshake, relaySocketSender, RelayTransport } = await import(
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
  const transcript = `tako-relay-v1\n${hostID}\n${sessionID}\n${client.offer.public_key}\n${client.offer.nonce}\n${publicKey}\nsocket-v1`;
  const signature = b64(
    await crypto.subtle.sign('Ed25519', signing.privateKey, encode(transcript)),
  );
  const answer = { type: 'relay.answer', public_key: publicKey, signature, flow_control:'socket-v1' };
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
test('transport sends every message immediately and closes bounded queues', {timeout:2000}, async () => {
  const f = await fixture(),
    cipher = await f.client.accept(f.answer);
  let sends = 0, failures = 0, allSent;
  const delivered = new Promise(resolve => allSent = resolve);
  const transport = new RelayTransport(
    cipher,
    () => {
      if (++sends === 101) allSent();
    },
    () => failures++,
  );
  transport.createChannel('tako-rpc');
  for (let i = 0; i < 100; i++) transport.queue(2, 1, encode('small output'));
  await delivered;
  assert.equal(sends, 101, 'each write is sent independently');
  assert.throws(() => transport.queue(2, 1, new Uint8Array(97 * 1024)), /queue limit/);
  assert.equal(failures, 1);
  assert.equal(transport.bufferedAmount, 0);
  assert.equal(transport.channels.size, 0);
});

const policy = {
  enabled: true,
  p2p_timeout_ms: 5000,
  queue_limit_mib: 4,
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

test('terminal messages preserve the order of earlier queued records', async () => {
  const packets=[];
  const transport=new RelayTransport(passthroughCipher(),frame=>packets.push(frame),error=>{throw error;},policy);
  const terminal=transport.createChannel('tako-ws:/api/v1/terminals/test/stream');
  for(let i=0;i<8;i++)await Promise.resolve();
  terminal.readyState='open';
  transport.queue(2,terminal.id,encode('earlier'));
  terminal.send('key');
  for(let i=0;i<16;i++)await Promise.resolve();
  assert.equal(packets.length,3);
  assert.deepEqual(packets.slice(1).map(frame=>Buffer.from(frame.payload,'base64').subarray(9).toString()),['earlier','key']);
  transport.close();
});

test('closing during an asynchronous send releases buffers without negative accounting', async () => {
  let release;
  const held = new Promise(resolve => release = resolve);
  const transport = new RelayTransport(passthroughCipher(), () => held, error => { throw error; }, {...policy});
  transport.createChannel('tako-rpc');
  await new Promise(resolve => setTimeout(resolve, 0));
  transport.close(); release();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(transport.bufferedAmount, 0);
  assert.equal(transport.channels.size, 0);
});


test('relay requires the signed socket-flow protocol and rejects old handshakes', async () => {
  const f=await fixture();
  assert.equal(f.client.offer.flow_control,'socket-v1');
  await f.client.accept(f.answer);
  await assert.rejects(f.client.accept({...f.answer,flow_control:undefined}),/Unsupported relay flow control/);
  await assert.rejects(f.client.accept({...f.answer,flow_control:'other'}),/Unsupported relay flow control/);
});

test('socket flow sends bulk without ACKs or a batching delay', async () => {
  const packets = [], failures = [];
  const cipher = passthroughCipher();
  const transport = new RelayTransport(cipher, frame => packets.push(frame), error => failures.push(error), {...policy});
  for(let i=0;i<32;i++) transport.queue(3, 1, new Uint8Array(40000).fill(i));
  // Microtasks are enough for a writable socket; no timer or ACK is needed.
  for(let i=0;i<150;i++) await Promise.resolve();
  assert.equal(packets.length, 32);
  assert.equal(transport.bufferedAmount, 0);
  assert.equal(failures.length, 0);
  assert.deepEqual(packets.map(frame => Buffer.from(frame.payload,'base64')[9]), Array.from({length:32},(_,i)=>i));
  transport.close();
});

test('socket sender writes immediately and only polls when native buffer is congested', async () => {
  const sent = [];
  let current = true;
  const socket = {readyState:1,bufferedAmount:0,send:value=>sent.push(JSON.parse(value))};
  const send = relaySocketSender(socket, {...policy,queue_limit_mib:1}, () => current);
  const first = send({type:'relay.data',counter:1});
  assert.equal(sent.length,1,'healthy socket sends before yielding');
  await first;
  socket.bufferedAmount=1024*1024+1;
  let released=false;
  const second=send({type:'relay.data',counter:2}).then(()=>released=true);
  await Promise.resolve();
  assert.equal(released,false);
  assert.equal(sent.length,1);
  socket.bufferedAmount=0;
  await second;
  assert.deepEqual(sent.map(frame=>frame.counter),[1,2]);
  socket.bufferedAmount=1024*1024+1;
  const cancelled=assert.rejects(send({type:'relay.data',counter:3}),/disconnected/);
  current=false;
  await cancelled;
  assert.equal(sent.length,2,'cancelled traffic cannot reach the wire');
});

test('congested socket flow keeps queues bounded and close discards pending frames', async () => {
  const socket={readyState:1,bufferedAmount:2*1024*1024,send:()=>assert.fail('congested socket must not send')};
  const failures=[];
  let current=true;
  const transport=new RelayTransport(passthroughCipher(),relaySocketSender(socket,{...policy,queue_limit_mib:1},()=>current),error=>failures.push(error),{...policy,queue_limit_mib:1});
  for(let i=0;i<10;i++)transport.queue(3,1,new Uint8Array(96*1024));
  assert.throws(()=>transport.queue(3,1,new Uint8Array(96*1024)),/queue limit/);
  current=false;
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(transport.bufferedAmount,0);
  assert.equal(failures.length,1);
});


test('incoming encrypted frames cannot build an unbounded decrypt queue', async () => {
  const failures=[];
  const transport=new RelayTransport(passthroughCipher(),()=>{},error=>failures.push(error),{...policy,queue_limit_mib:1});
  const payload='A'.repeat(150000);
  for(let i=0;i<512;i++)transport.receive({type:'relay.data',counter:i+1,payload});
  assert.equal(failures.length,1);
  assert.match(failures[0].message,/receive queue limit/);
  transport.receive({type:'relay.data',counter:9,payload:'A'.repeat(150000)});
  await Promise.resolve();
  assert.equal(failures.length,1,'closed receiver no longer retains frames');
});
