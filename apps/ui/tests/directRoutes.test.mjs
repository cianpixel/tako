import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {webcrypto as crypto} from 'node:crypto';
import ts from 'typescript';
const url=source=>`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const compile=file=>ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const settingsURL=url(compile('../../../packages/remote/src/relaySettings.ts'));
const relayURL=url(compile('../../../packages/remote/src/relayTransport.ts').replace("'./relaySettings'",JSON.stringify(settingsURL)));
// Health RPC delivery is isolated here; the Go interoperability test exercises
// actual encryption, framing, authentication, grant replay and revocation.
const shimURL=url(`export {createRelayHandshake, relaySocketSender} from ${JSON.stringify(relayURL)};
export class RelayTransport {
 createChannel(){const rpc={send:()=>queueMicrotask(()=>{
 rpc.onmessage({data:JSON.stringify({t:'res_head',seq:1,status:200})});
 const body=new TextEncoder().encode('{"status":"ok"}'), frame=new Uint8Array(body.length+5);frame[0]=16;new DataView(frame.buffer).setUint32(1,1);frame.set(body,5);
 rpc.onmessage({data:frame.buffer});rpc.onmessage?.({data:JSON.stringify({t:'res_end',seq:1})});
 })};queueMicrotask(()=>rpc.onopen?.());return rpc;}
 close(){} receive(){}
}`);
const {createDirectAttempt,allowedDirectURL}=await import(url(compile('../../../packages/remote/src/directRoutes.ts').replace("'./relayTransport'",JSON.stringify(shimURL))));
const {DEFAULT_RELAY_SETTINGS:policy}=await import(settingsURL);
const b64=value=>Buffer.from(value).toString('base64url');
const encode=value=>new TextEncoder().encode(value);

test('route candidates accept only private literals and Tailscale HTTPS',()=>{
 for(const address of ['ws://192.168.1.5:9999/tako-route','ws://10.1.1.2:8888/tako-route','ws://100.80.1.2:8888/tako-route','wss://pc.test.ts.net/tako-connect/tako-route']) assert.equal(allowedDirectURL(address),true,address);
 for(const address of ['ws://127.0.0.1/tako-route','ws://8.8.8.8/tako-route','https://192.168.1.5/tako-route','wss://evil.example/tako-route','ws://user:password@10.1.1.2/tako-route','ws://10.1.1.2/tako-route?token=secret']) assert.equal(allowedDirectURL(address),false,address);
});

test('one paired identity verifies the signed list and races usable encrypted routes',async()=>{
 const original=globalThis.WebSocket;
 const signing=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const pinned=b64(await crypto.subtle.exportKey('raw',signing.publicKey));
 const sockets=[];
 class Socket {
  static OPEN=1;
  readyState=0;
  constructor(address){this.url=address;sockets.push(this);queueMicrotask(()=>{if(this.readyState===3)return;this.readyState=1;this.onopen?.();});}
  send(value){const open=JSON.parse(value);assert.equal(open.type,'route.open');assert.equal(open.session_id,'session');assert.equal(open.resume_token,undefined);
    void (async()=>{
      const key=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
      const publicKey=b64(await crypto.subtle.exportKey('raw',key.publicKey));
      const signature=b64(await crypto.subtle.sign('Ed25519',signing.privateKey,encode(`tako-relay-v1\npc\nsession\n${open.public_key}\n${open.nonce}\n${publicKey}\nsocket-v1`)));
      setTimeout(()=>{if(this.readyState===1)this.onmessage?.({data:JSON.stringify({type:'relay.answer',flow_control:'socket-v1',public_key:publicKey,signature})});},this.url.includes('192.')?80:0);
    })();
  }
  close(){if(this.readyState===3)return;this.readyState=3;this.onclose?.();}
 }
 globalThis.WebSocket=Socket;
 let attempt;
 try{
  let ready;const done=new Promise(resolve=>ready=resolve);
  attempt=await createDirectAttempt('pc','session',pinned,policy,ready);
  const payload=JSON.stringify([{url:'ws://192.168.1.5:9/tako-route',kind:'lan',ticket:'A'.repeat(43)},{url:'ws://100.80.1.2:9/tako-route',kind:'tailscale',ticket:'B'.repeat(43)},{url:'wss://pc.test.ts.net/tako-route',kind:'tailscale',ticket:'C'.repeat(43)}]);
  const transcript=`tako-routes-v1\npc\nsession\n${attempt.offer.public_key}\n${attempt.offer.nonce}\n${payload}`;
  const signature=b64(await crypto.subtle.sign('Ed25519',signing.privateKey,encode(transcript)));
  await attempt.accept({type:'route.answer',payload:payload.replace('192.168.1.5','192.168.1.6'),signature});
  assert.equal(sockets.length,0,'changed endpoints must fail signature validation');
  await attempt.accept({type:'route.answer',payload,signature});
  let timer;const connection=await Promise.race([done,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('route selection timed out')),2000))]);clearTimeout(timer);
  assert.equal(connection.kind,'tailscale','fastest verified health response wins');
  assert.equal(sockets.length,2,'working IP routes must win before the optional Serve fallback is opened');
  assert.equal(sockets[0].readyState,3,'losing route is closed');
  let lost=false;connection.onLost=()=>lost=true;connection.socket.close();assert.equal(lost,true);
 } finally{attempt?.cancel();globalThis.WebSocket=original;}
});
