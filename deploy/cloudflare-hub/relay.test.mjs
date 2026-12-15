import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const source = readFileSync(new URL('./src/index.js', import.meta.url), 'utf8');
const {
  default: Worker,
  TakoHostSignalRoom,
  DEFAULT_RELAY_SETTINGS,
} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
function fixture(policy) {
  const socket = (attachment) => ({
    attachment,
    sent: [],
    readyState: 1,
    deserializeAttachment() {
      return this.attachment;
    },
    serializeAttachment(value) {
      this.attachment = value;
    },
    send(value) {
      this.sent.push(JSON.parse(value));
    },
    close(code) {
      this.readyState = 3;
      this.closeCode = code;
    },
  });
  const host = socket({ role: 'host' }),
    a = socket({ role: 'client', sessionId: 'a', label: 'Phone A' }),
    b = socket({ role: 'client', sessionId: 'b', label: 'Phone B' });
  const sockets = [host, a, b];
  const room = new TakoHostSignalRoom(
    {
      getWebSockets: (tag) =>
        sockets.filter(
          (s) =>
            (!tag ||
              (tag === 'host'
                ? s.attachment.role === 'host'
                : tag === `client:${s.attachment.sessionId}`)),
        ),
    },
    {
      DB: {
        prepare: () => ({
          run: async () => {},
          first: async () => (policy ? { value: JSON.stringify(policy) } : null),
        }),
      },
    },
  );
  return { room, host, a, b };
}
test('opaque relay frames are scoped to the authenticated client session', async () => {
  const { room, host, a, b } = fixture();
  await room.webSocketMessage(
    a,
    JSON.stringify({ type: 'relay.offer', flow_control:'socket-v1', session_id: 'b', public_key: 'key', nonce: 'nonce' }),
  );
  assert.equal(host.sent[0].session_id, 'a');
  assert.equal(host.sent[0].flow_control, 'socket-v1');
  assert.equal(host.sent[0].client_device_name, 'Phone A');
  await room.webSocketMessage(
    host,
    JSON.stringify({ type: 'relay.answer', flow_control:'socket-v1', session_id: 'a', signature: 'sig' }),
  );
  assert.equal(a.sent.length, 1);
  assert.equal(a.sent[0].flow_control, 'socket-v1');
  assert.equal(b.sent.length, 0);
  const payload = 'x'.repeat(100000);
  await room.webSocketMessage(
    a,
    JSON.stringify({ type: 'relay.data', session_id: 'b', counter: 1, payload }),
  );
  assert.equal(host.sent[1].session_id, 'a');
  assert.equal(host.sent[1].payload, payload);
  await room.webSocketMessage(
    host,
    JSON.stringify({ type: 'relay.data', session_id: 'b', counter: 1, payload }),
  );
  assert.equal(b.sent[0].payload, payload);
});
test('Hub rejects oversized or malformed frames', async () => {
  const { room, a, b } = fixture();
  await room.webSocketMessage(a, 'x'.repeat(196609));
  assert.equal(a.closeCode, 1009);
  await room.webSocketMessage(
    b,
    JSON.stringify({ type: 'relay.data', counter: -1, payload: 'bad' }),
  );
  assert.equal(b.closeCode, 1008);
});
test('disconnect releases host relay state and host loss closes clients', async () => {
  const { room, host, a, b } = fixture();
  await room.webSocketClose(a);
  assert.deepEqual(host.sent[0], { type: 'relay.close', session_id: 'a' });
  host.readyState = 3;
  await room.webSocketClose(host);
  assert.equal(b.closeCode, 1012);
});

test('disabled Hub policy blocks a relay offer even if the client requests otherwise', async () => {
  const policy = { ...DEFAULT_RELAY_SETTINGS, enabled: false };
  const { room, host, a } = fixture(policy);
  await room.webSocketMessage(
    a,
    JSON.stringify({
      type: 'relay.offer',
      relay_settings: { ...policy, enabled: true },
      public_key: 'key',
      nonce: 'nonce',
    }),
  );
  assert.equal(host.sent.length, 0);
  assert.equal(a.sent[0].type, 'relay.error');
});

test('public config works without a host; only the Hub administrator can save persistent policy', async () => {
  let saved = null,
    userID = 'admin-id';
  const env = {
    DB: {
      prepare(sql) {
        return {
          args: [],
          bind(...args) {
            this.args = args;
            return this;
          },
          async first() {
            if (sql.includes('COUNT(*)')) return { cnt: 1 };
            if (sql.includes('hub_sessions s JOIN'))
              return {
                id: userID,
                username: 'user',
                created_at: 1,
                expires_at: Date.now() + 100000,
              };
            if (sql.includes("password_hash<>''")) return { id: 'admin-id' };
            if (sql.includes('SELECT value FROM hub_settings'))
              return saved ? { value: saved } : null;
            return null;
          },
          async run() {
            if (sql.startsWith('INSERT INTO hub_settings')) saved = this.args[0];
          },
        };
      },
    },
  };
  const request = (method, path, body, authorized = true) =>
    Worker.fetch(
      new Request('https://hub.test' + path, {
        method,
        headers: authorized
          ? { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' }
          : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );
  let result = await request('GET', '/api/hub/v1/config', null, false);
  assert.equal(result.status, 200);
  const config = await result.json();
  assert.deepEqual(config.relay_settings, DEFAULT_RELAY_SETTINGS);
  assert.deepEqual(config.ice_servers, [], 'Hub never advertises external STUN/TURN servers');
  const policy = { ...DEFAULT_RELAY_SETTINGS, enabled: false, queue_limit_mib: 2 };
  assert.equal((await request('PUT', '/api/hub/v1/relay-settings', policy, false)).status, 401);
  userID = 'visitor';
  assert.equal((await request('PUT', '/api/hub/v1/relay-settings', policy)).status, 403);
  userID = 'admin-id';
  assert.equal(
    (await request('PUT', '/api/hub/v1/relay-settings', { ...policy, queue_limit_mib: 0 })).status,
    400,
  );
  assert.equal((await request('PUT', '/api/hub/v1/relay-settings', policy)).status, 200);
  result = await request('GET', '/api/hub/v1/config', null, false);
  assert.deepEqual((await result.json()).relay_settings, policy);
  result = await request('GET', '/api/hub/v1/me');
  assert.equal((await result.json()).is_admin, true);
});

test('client signaling rejects an untrusted browser origin before authentication', async () => {
 const env={DB:{prepare(){return {bind(){return this},first:async()=>({cnt:1})}}}};
 for (const origin of ['https://attacker.example', 'null', 'https://hub.test.attacker.example']) {
  const req = new Request('https://hub.test/api/hub/v1/ws/signal', {headers:{Origin:origin}});
  const response = await Worker.fetch(req,env);
  assert.equal(response.status,403,origin);
 }
});

test('simultaneous device polls deliver the host token only once', async () => {
 let staged='thk_secret';
 let reads=0, release;
 const bothRead = new Promise(resolve => { release = resolve; });
 const env={DB:{prepare(sql){return {
  args:[],bind(...args){this.args=args;return this},
  async first(){
   if(sql.includes('COUNT(*)'))return {cnt:1};
   if(sql.includes('FROM hub_device_codes')){
    const token=staged;
    if(++reads===2) release();
    await bothRead;
    return {status:'approved',approved_host_id:'pc',issued_raw_host_token:token,approved_username:'admin',expires_at:Date.now()+60000};
   }
   return null;
  },
  async run(){
   if(sql.startsWith('UPDATE hub_device_codes SET issued_raw_host_token')) {
    const claimed=staged!=='' && staged===this.args[1];
    if(claimed) staged='';
    return {meta:{changes:claimed?1:0}};
   }
   return {meta:{changes:0}};
  }
 };}}};
 const request=()=>Worker.fetch(new Request('https://hub.test/api/hub/v1/device/poll',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({device_code:'test'})}),env);
 const responses=await Promise.all([request(),request()]);
 const values=await Promise.all(responses.map(response=>response.json()));
 assert.equal(values.filter(value=>value.host_token==='thk_secret').length,1);
});

test('GitHub accounts can set a password and linked sessions require it for changes', async () => {
  const user = { id: 'user-id', username: 'github-user', github_login: 'github-user', password_hash: '', created_at: 1 };
  const env = { DB: { prepare(sql) { return {
    args: [],
    bind(...args) { this.args = args; return this; },
    async first() {
      if (sql.includes('COUNT(*)')) return { cnt: 1 };
      if (sql.includes('hub_sessions s JOIN')) return { ...user, expires_at: Date.now() + 100000 };
      if (sql.includes('SELECT username, password_hash')) return user;
      if (sql.includes("password_hash<>''")) return { id: user.id };
      return null;
    },
    async run() {
      if (sql.startsWith('UPDATE hub_users SET username')) {
        [user.username, user.password_hash] = this.args;
      }
    },
  }; } } };
  const request = (method, path, body) => Worker.fetch(new Request('https://hub.test' + path, {
    method, headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), env);
  let result = await request('GET', '/api/hub/v1/me');
  assert.equal((await result.json()).user.auth_provider, 'github');
  result = await request('POST', '/api/hub/v1/auth/password', { new_username: 'renamed', new_password: 'short' });
  assert.equal(result.status, 400);
  result = await request('POST', '/api/hub/v1/auth/password', { new_username: 'renamed', new_password: 'new-password-123' });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).user.auth_provider, 'password+github');
  result = await request('GET', '/api/hub/v1/me');
  assert.equal((await result.json()).user.auth_provider, 'password+github');
  result = await request('POST', '/api/hub/v1/auth/password', { new_username: 'another' });
  assert.equal(result.status, 400);
  result = await request('POST', '/api/hub/v1/auth/password', { current_password: 'new-password-123', new_username: 'another' });
  assert.equal(result.status, 200);
  assert.equal(user.username, 'another');
});

 test('closed sockets retained by Durable Objects are skipped when routing handshakes',async()=>{
 const {room,host,a}=fixture();const live={...host,readyState:1,sent:[],send(value){this.sent.push(JSON.parse(value));}};
 host.readyState=3;const previous=room.ctx.getWebSockets;room.ctx.getWebSockets=tag=>tag==='host'?[host,live]:previous(tag);
 await room.webSocketMessage(a,JSON.stringify({type:'signal.offer',sdp:'offer'}));
 await room.webSocketMessage(a,JSON.stringify({type:'relay.offer',public_key:'key',nonce:'nonce'}));
 assert.equal(host.sent.length,0);assert.equal(live.sent.length,2);
 });

test('client handshake advertises the actual host capability and Hub policy',async()=>{
 const originalResponse=globalThis.Response,originalPair=globalThis.WebSocketPair;
 const sent=[];
 globalThis.WebSocketPair=class{constructor(){return {0:{},1:{serializeAttachment(){},send(value){sent.push(JSON.parse(value));}}};}};
 globalThis.Response=class extends originalResponse{constructor(body,options){if(options?.status===101)return {status:101};super(body,options);}};
 try{
  const policy={...DEFAULT_RELAY_SETTINGS,enabled:false,};const {room,host}=fixture(policy);host.attachment.relay_version=1;room.ctx.acceptWebSocket=()=>{};
  assert.equal((await room.fetch(new Request('https://do.internal/client'))).status,101);
  assert.equal(sent[0].relay_supported,false);assert.deepEqual(sent[0].relay_settings,policy);
 }finally{globalThis.Response=originalResponse;globalThis.WebSocketPair=originalPair;}
});

test('host replacement closes stale clients so they can reconnect', async () => {
 const originalResponse=globalThis.Response, originalPair=globalThis.WebSocketPair;
 const {room,host,a,b}=fixture();
 globalThis.WebSocketPair=class { constructor(){return {0:{},1:{serializeAttachment(){}}};} };
 globalThis.Response=class extends originalResponse{constructor(body,options){if(options?.status===101)return {status:101};super(body,options);}};
 room.ctx.acceptWebSocket=()=>{};
 try {
  assert.equal((await room.fetch(new Request('https://do.internal/host'))).status,101);
  assert.equal(host.closeCode,1001);
  assert.equal(a.closeCode,1012);
  assert.equal(b.closeCode,1012);
 } finally { globalThis.Response=originalResponse; globalThis.WebSocketPair=originalPair; }
});


test('direct route offers use the authenticated session and device revoke closes its lease only',async()=>{
 const {room,host,a,b}=fixture();a.attachment.deviceId='phone-a';b.attachment.deviceId='phone-b';
 await room.webSocketMessage(a,JSON.stringify({type:'route.offer',session_id:'b',public_key:'key',nonce:'nonce',lease:true}));
 assert.equal(host.sent[0].session_id,'a');assert.equal(host.sent[0].lease,true);
 await room.webSocketMessage(host,JSON.stringify({type:'route.answer',session_id:'a',payload:'[]',signature:'signed'}));
 assert.equal(a.sent[0].type,'route.answer');assert.equal(b.sent.length,0);
 const response=await room.fetch(new Request('https://do.internal/revoke',{method:'POST',body:JSON.stringify({deviceId:'phone-a'})}));
 assert.equal(response.status,200);assert.equal(a.closeCode,1008);assert.equal(b.readyState,1);
 assert.equal(host.sent.at(-1).session_id,'a');assert.equal(host.sent.at(-1).type,'relay.close');
});


test('paired-device management scopes listing and revocation to the authenticated PC',async()=>{
 const {createHash}=await import('node:crypto');const tokenHash=createHash('sha256').update('thk_good').digest('hex');const deleted=[],revoked=[];
 const env={DB:{prepare(sql){return {args:[],bind(...args){this.args=args;return this;},async first(){if(sql.includes('COUNT(*)'))return {cnt:1};if(sql.includes('WHERE token_hash'))return this.args[0]===tokenHash?{id:'pc-a',user_id:'owner'}:null;return null;},async all(){assert.equal(this.args[0],'pc-a');return {results:[{id:'phone-a',device_name:'Phone'}]};},async run(){if(sql.startsWith('DELETE FROM hub_paired_devices'))deleted.push(this.args);return {meta:{changes:1}};}};}},SIGNAL_ROOM:{idFromName:id=>id,get:id=>({fetch:async request=>{revoked.push({host:id,...await request.json()});return new Response('{}');}})}};
 const request=(method,path,token)=>Worker.fetch(new Request('https://hub.test'+path,{method,headers:token?{Authorization:'Bearer '+token}:{}}),env);
 assert.equal((await request('GET','/api/hub/v1/host/devices')).status,401);
 assert.equal((await request('DELETE','/api/hub/v1/host/devices/phone-a','thk_fake')).status,401);
 const list=await request('GET','/api/hub/v1/host/devices','thk_good');assert.equal(list.status,200);assert.equal((await list.json()).items[0].id,'phone-a');
 assert.equal((await request('DELETE','/api/hub/v1/host/devices/phone-a','thk_good')).status,200);
 assert.deepEqual(deleted,[['pc-a','phone-a']]);assert.deepEqual(revoked,[{host:'pc-a',deviceId:'phone-a'}]);
 assert.equal((await request('DELETE','/api/hub/v1/host/devices/','thk_good')).status,400);
});
