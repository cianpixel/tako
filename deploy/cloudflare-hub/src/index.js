// Cloudflare Worker + D1 + Durable Object implementation of Tako Hub (/api/hub/v1/*)
// 100% wire-compatible with Go `internal/hub` + `cmd/tako-hub`.

const SESSION_COOKIE = 'tako_hub_session';
// Cloudflare Workers WebCrypto (`workerd`) enforces a maximum of 100,000 PBKDF2 iterations.
const PBKDF2_ITERATIONS = 100000;
const DEFAULT_ICE_SERVERS = [];

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.trim()));
  return toHex(buf);
}

function randomToken(prefix, byteLen) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return prefix + toHex(b);
}

function randomReadablePassword(len = 20) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  return Array.from(b, (v) => alphabet[v % alphabet.length]).join('');
}

function randomUserCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  const s = Array.from(b, (v) => chars[v % chars.length]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

async function hashPasswordPBKDF2(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    keyMat,
    256,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(bits)}`;
}

async function verifyPasswordPBKDF2(password, encoded) {
  const parts = (encoded || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iter = Number(parts[1]);
  if (!Number.isFinite(iter) || iter < 10000 || iter > 2000000) return false;
  const salt = fromHex(parts[2]);
  const expected = fromHex(parts[3]);
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
      keyMat,
      expected.length * 8,
    ),
  );
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
  return diff === 0;
}

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function errResp(status, code, message) {
  return jsonResp({ error: { code, message } }, status);
}

function parseCookie(req, name) {
  const raw = req.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

function extractToken(req, cookieName) {
  const authz = req.headers.get('Authorization') || '';
  if (authz.startsWith('Bearer ')) return authz.slice(7).trim();
  if (cookieName) {
    const c = parseCookie(req, cookieName);
    if (c) return c;
  }
  return '';
}

export const DEFAULT_RELAY_SETTINGS = {enabled:true,queue_limit_mib:4};
export function validRelaySettings(s) {
 return !!s && typeof s.enabled==='boolean' && Number.isInteger(s.queue_limit_mib)&&s.queue_limit_mib>=1&&s.queue_limit_mib<=16;
}
let relaySchemaReady=false;
async function relaySettings(env) {
 if(!relaySchemaReady){await env.DB.prepare('CREATE TABLE IF NOT EXISTS hub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run();relaySchemaReady=true;}
 const row=await env.DB.prepare("SELECT value FROM hub_settings WHERE key='relay'").first();
 if(!row)return {...DEFAULT_RELAY_SETTINGS};
 try{const parsed=JSON.parse(row.value);return validRelaySettings(parsed)?Object.fromEntries(Object.keys(DEFAULT_RELAY_SETTINGS).map(key=>[key,parsed[key]])):{...DEFAULT_RELAY_SETTINGS};}catch{return {...DEFAULT_RELAY_SETTINGS};}
}
async function isHubAdmin(env,userID) {
 const row=await env.DB.prepare("SELECT id FROM hub_users WHERE password_hash<>'' ORDER BY created_at,id LIMIT 1").first();
 return row?.id===userID;
}

let bootstrappedThisIsolate = false;

async function ensureSchemaTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hub_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL DEFAULT '',
      github_id TEXT NOT NULL DEFAULT '',
      github_login TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hub_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hub_hosts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      hostname TEXT NOT NULL,
      os TEXT NOT NULL,
      arch TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '',
      public_key TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      last_seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hub_paired_devices (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES hub_hosts(id) ON DELETE CASCADE,
      device_name TEXT NOT NULL,
      resume_token_hash TEXT NOT NULL UNIQUE,
      last_seen_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hub_device_codes (
      device_code_hash TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
      hostname TEXT NOT NULL,
      os TEXT NOT NULL,
      arch TEXT NOT NULL,
      version TEXT NOT NULL,
      public_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      approved_host_id TEXT NOT NULL DEFAULT '',
      issued_raw_host_token TEXT NOT NULL DEFAULT '',
      approved_username TEXT NOT NULL DEFAULT '',
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hub_invites (
      token_hash TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES hub_hosts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`),
  ]);
}

async function ensureAdminBootstrapped(env) {
  if (bootstrappedThisIsolate) return;
  let row;
  try {
    row = await env.DB.prepare('SELECT COUNT(*) as cnt FROM hub_users').first();
  } catch {
    await ensureSchemaTables(env);
    row = await env.DB.prepare('SELECT COUNT(*) as cnt FROM hub_users').first();
  }
  if (row && Number(row.cnt) > 0) {
    bootstrappedThisIsolate = true;
    return;
  }
  const username = (env.TAKO_HUB_ADMIN_USER || 'admin').trim() || 'admin';
  const configuredPass = (env.TAKO_HUB_ADMIN_PASSWORD || '').trim();
  const password = configuredPass || randomReadablePassword(20);
  const hash = await hashPasswordPBKDF2(password);
  const id = 'usr_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  await env.DB.prepare(
    'INSERT OR IGNORE INTO hub_users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, username, hash, Date.now())
    .run();
  bootstrappedThisIsolate = true;
  if (!configuredPass) {
    console.log('================================================================');
    console.log('  TAKO HUB INITIALIZED (Public Sign-up Locked)');
    console.log(`  Admin Username : ${username}`);
    console.log(`  Admin Password : ${password}`);
    console.log('================================================================');
  }
}

async function currentUser(req, env) {
  const url = new URL(req.url);
  const raw = extractToken(req, SESSION_COOKIE) || url.searchParams.get('session_token') || '';
  if (!raw) return null;
  const hash = await sha256Hex(raw);
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.github_login, u.password_hash, u.created_at, s.expires_at
     FROM hub_sessions s JOIN hub_users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
  )
    .bind(hash)
    .first();
  if (!row || Date.now() > Number(row.expires_at)) return null;
  return {
    token: raw,
    user: {
      id: row.id,
      username: row.username,
      auth_provider: row.github_login ? (row.password_hash ? 'password+github' : 'github') : 'password',
      created_at: Number(row.created_at),
    },
  };
}

async function authenticateHost(req, env) {
  const url = new URL(req.url);
  const raw = extractToken(req, '') || url.searchParams.get('token') || '';
  if (!raw.startsWith('thk_')) return null;
  const hash = await sha256Hex(raw);
  return await env.DB.prepare(
    'SELECT id, user_id, name, hostname, os, arch, version, public_key, last_seen_at FROM hub_hosts WHERE token_hash = ?',
  )
    .bind(hash)
    .first();
}

async function getLiveHostStatus(env, hostId) {
  try {
    const id = env.SIGNAL_ROOM.idFromName(hostId);
    const stub = env.SIGNAL_ROOM.get(id);
    const res = await stub.fetch('https://do.internal/status');
    return await res.json();
  } catch {
    return { online: false, active_terminals: 0, version: '' };
  }
}

function assetMimeType(pathname) {
  const ext = pathname.slice(pathname.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.html':
      return 'text/html; charset=utf-8';
    case '.ttf':
      return 'font/ttf';
    case '.woff2':
      return 'font/woff2';
    case '.wasm':
      return 'application/wasm';
    default:
      return 'application/octet-stream';
  }
}

async function serveStaticAssets(req, env) {
  if (!env.ASSETS) return new Response('Not Found', { status: 404 });
  const url = new URL(req.url);
  let res = await env.ASSETS.fetch(req);
  if (res.status !== 404) return res;

  // Support Tako's pre-compressed `.js.gz` / `.css.gz` / `.svg.gz` embedded assets.
  // Decompress to plain JS/CSS/SVG in-worker so Cloudflare's edge never double-gzips!
  if (/\.(js|mjs|css|svg)$/i.test(url.pathname)) {
    const gzUrl = new URL(`${url.pathname}.gz`, url.origin);
    const gzRes = await env.ASSETS.fetch(new Request(gzUrl.toString(), { method: 'GET' }));
    if (gzRes.status === 200 && gzRes.body) {
      const rawBytes = new Uint8Array(await gzRes.arrayBuffer());
      const isGzipMagic = rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b;
      const bodyOut = isGzipMagic
        ? new Blob([rawBytes]).stream().pipeThrough(new DecompressionStream('gzip'))
        : rawBytes;
      return new Response(bodyOut, {
        status: 200,
        headers: {
          'Content-Type': assetMimeType(url.pathname),
          'Cache-Control': url.pathname.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600',
        },
      });
    }
    return new Response('Asset Not Found', { status: 404 });
  }

  if (url.pathname.startsWith('/assets/')) {
    return new Response('Asset Not Found', { status: 404 });
  }

  // SPA fallback to index.html for client-side routes
  const indexUrl = new URL('/index.html', url.origin);
  return env.ASSETS.fetch(new Request(indexUrl.toString(), { method: 'GET' }));
}

export default {
  async fetch(req, env) {
    try {
      return await handleHubFetch(req, env);
    } catch (err) {
      console.error('Tako Hub Worker error:', err);
      return errResp(500, 'HUB_INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
    }
  },
};

async function handleHubFetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const corsHeaders = {};
    if (env.TAKO_HUB_CORS_ORIGIN && origin && (env.TAKO_HUB_CORS_ORIGIN === '*' || env.TAKO_HUB_CORS_ORIGIN === origin)) {
      corsHeaders['Access-Control-Allow-Origin'] = origin;
      corsHeaders['Access-Control-Allow-Credentials'] = 'true';
      corsHeaders['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
      corsHeaders['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (!url.pathname.startsWith('/api/hub/v1/')) {
      if (url.pathname.startsWith('/api/')) {
        return errResp(404, 'HUB_ONLY', 'This server is a Tako Hub portal');
      }
      return serveStaticAssets(req, env);
    }

    await ensureAdminBootstrapped(env);
    const p = url.pathname;

    if (p === '/api/hub/v1/config' && req.method === 'GET') {
      return jsonResp(
        {
          is_tako_hub: true,
          version: '1.0.0',
          allow_signup: false,
          github_enabled: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
          ice_servers: DEFAULT_ICE_SERVERS,
          relay_supported: true,
          relay_settings: await relaySettings(env),
        },
        200,
        corsHeaders,
      );
    }

    if (p === '/api/hub/v1/relay-settings' && req.method === 'PUT') {
      const auth=await currentUser(req,env);
      if(!auth)return errResp(401,'UNAUTHORIZED','Hub login required');
      if(!await isHubAdmin(env,auth.user.id))return errResp(403,'ADMIN_REQUIRED','Hub administrator required');
      if(Number(req.headers.get('Content-Length')||0)>4096)return errResp(400,'INVALID_RELAY_SETTINGS','settings too large');
      const text=await req.text();if(text.length>4096)return errResp(400,'INVALID_RELAY_SETTINGS','settings too large');
      let settings;try{settings=JSON.parse(text);}catch{return errResp(400,'INVALID_RELAY_SETTINGS','invalid JSON');}
      if(!validRelaySettings(settings))return errResp(400,'INVALID_RELAY_SETTINGS','settings outside supported limits');
      await relaySettings(env);
      const saved=Object.fromEntries(Object.keys(DEFAULT_RELAY_SETTINGS).map(key=>[key,settings[key]]));
      await env.DB.prepare("INSERT INTO hub_settings(key,value) VALUES('relay',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(saved)).run();
      return jsonResp({relay_settings:saved},200,corsHeaders);
    }

    if (p === '/api/hub/v1/me'  && req.method === 'GET') {
      const auth = await currentUser(req, env);
      if (!auth) return jsonResp({ authenticated: false }, 200, corsHeaders);
      return jsonResp({ authenticated: true, user: auth.user, is_admin: await isHubAdmin(env,auth.user.id) }, 200, corsHeaders);
    }

    if (p === '/api/hub/v1/auth/login' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const row = await env.DB.prepare(
        'SELECT id, username, password_hash, github_login, created_at FROM hub_users WHERE username = ?',
      )
        .bind((body.username || '').trim())
        .first();
      if (!row || !row.password_hash || !(await verifyPasswordPBKDF2(body.password || '', row.password_hash))) {
        return errResp(401, 'INVALID_CREDENTIALS', 'invalid username or password');
      }
      const sessTok = randomToken('ths_', 32);
      const now = Date.now();
      await env.DB.prepare(
        'INSERT INTO hub_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
      )
        .bind(await sha256Hex(sessTok), row.id, now + 30 * 86400 * 1000, now)
        .run();
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return jsonResp(
        {
          user: {
            id: row.id,
            username: row.username,
            auth_provider: row.github_login ? 'password+github' : 'password',
            created_at: Number(row.created_at),
          },
          session_token: sessTok,
        },
        200,
        {
          ...corsHeaders,
          'Set-Cookie': `${SESSION_COOKIE}=${sessTok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`,
        },
      );
    }

    if (p === '/api/hub/v1/auth/logout' && req.method === 'POST') {
      const auth = await currentUser(req, env);
      if (auth) {
        await env.DB.prepare('DELETE FROM hub_sessions WHERE token_hash = ?')
          .bind(await sha256Hex(auth.token))
          .run();
      }
      return jsonResp({ ok: true }, 200, {
        ...corsHeaders,
        'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
      });
    }

    if (p === '/api/hub/v1/auth/password' && req.method === 'POST') {
      const auth = await currentUser(req, env);
      if (!auth) return errResp(401, 'UNAUTHORIZED', 'login required');
      const body = await req.json().catch(() => ({}));
      const row = await env.DB.prepare('SELECT username, password_hash, github_login, created_at FROM hub_users WHERE id = ?')
        .bind(auth.user.id)
        .first();
      if (!row) return errResp(404, 'NOT_FOUND', 'user not found');
      if (row.password_hash && !(await verifyPasswordPBKDF2(body.current_password || '', row.password_hash))) {
        return errResp(400, 'UPDATE_FAILED', 'current password is incorrect');
      }
      const nextUser = (body.new_username || '').trim() || row.username;
      if (body.new_password && Array.from(body.new_password.trim()).length < 8) {
        return errResp(400, 'UPDATE_FAILED', 'new password must be at least 8 characters');
      }
      const nextHash = (body.new_password || '').trim()
        ? await hashPasswordPBKDF2(body.new_password.trim())
        : row.password_hash;
      await env.DB.prepare('UPDATE hub_users SET username = ?, password_hash = ? WHERE id = ?')
        .bind(nextUser, nextHash, auth.user.id)
        .run();
      return jsonResp(
        {
          user: {
            id: auth.user.id,
            username: nextUser,
            auth_provider: row.github_login ? (nextHash ? 'password+github' : 'github') : 'password',
            created_at: Number(row.created_at),
          },
        },
        200,
        corsHeaders,
      );
    }

    if (p === '/api/hub/v1/device/start' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      if (!(body.public_key || '').trim()) return errResp(400, 'MISSING_KEY', 'public_key is required');
      const deviceCode = randomToken('thdc_', 24);
      const userCode = randomUserCode();
      const now = Date.now();
      const exp = now + 10 * 60 * 1000;
      await env.DB.prepare(
        `INSERT INTO hub_device_codes (device_code_hash, user_code, hostname, os, arch, version, public_key, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
        .bind(
          await sha256Hex(deviceCode),
          userCode,
          body.hostname || '',
          body.os || '',
          body.arch || '',
          body.version || '',
          body.public_key.trim(),
          exp,
          now,
        )
        .run();
      return jsonResp({ device_code: deviceCode, user_code: userCode, expires_at: exp }, 200, corsHeaders);
    }

    if (p === '/api/hub/v1/device/info' && req.method === 'GET') {
      const auth = await currentUser(req, env);
      if (!auth) return errResp(401, 'UNAUTHORIZED', 'login required');
      const uc = (url.searchParams.get('user_code') || '').trim().toUpperCase();
      const row = await env.DB.prepare(
        'SELECT user_code, hostname, os, arch, version, public_key, status, expires_at FROM hub_device_codes WHERE user_code = ?',
      )
        .bind(uc)
        .first();
      if (!row || Date.now() > Number(row.expires_at)) return errResp(404, 'NOT_FOUND', 'device link code expired or not found');
      return jsonResp(row, 200, corsHeaders);
    }

    if (p === '/api/hub/v1/device/approve' && req.method === 'POST') {
      const auth = await currentUser(req, env);
      if (!auth) return errResp(401, 'UNAUTHORIZED', 'login required');
      const body = await req.json().catch(() => ({}));
      const uc = (body.user_code || '').trim().toUpperCase();
      const rec = await env.DB.prepare(
        'SELECT user_code, hostname, os, arch, version, public_key, status, expires_at FROM hub_device_codes WHERE user_code = ?',
      )
        .bind(uc)
        .first();
      if (!rec || rec.status !== 'pending' || Date.now() > Number(rec.expires_at)) {
        return errResp(400, 'APPROVE_FAILED', 'invalid or expired device code');
      }
      const hostId = 'host_' + (await sha256Hex(`${auth.user.id}:${rec.public_key}`)).slice(0, 16);
      const rawHostTok = randomToken('thk_', 32);
      const name = (body.display_name || '').trim() || rec.hostname || 'My Computer';
      const now = Date.now();
      const results = await env.DB.batch([
        env.DB.prepare(
          `UPDATE hub_device_codes SET status='approved', approved_host_id=?, issued_raw_host_token=?, approved_username=? WHERE user_code=? AND status='pending' AND expires_at>=?`,
        ).bind(hostId, rawHostTok, auth.user.username, uc, now),
        env.DB.prepare(
          `INSERT INTO hub_hosts (id, user_id, name, hostname, os, arch, version, public_key, token_hash, last_seen_at, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM hub_device_codes WHERE user_code=? AND issued_raw_host_token=?)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name, hostname=excluded.hostname, os=excluded.os, arch=excluded.arch, version=excluded.version, public_key=excluded.public_key, token_hash=excluded.token_hash, last_seen_at=excluded.last_seen_at`,
        ).bind(hostId, auth.user.id, name, rec.hostname, rec.os, rec.arch, rec.version, rec.public_key, await sha256Hex(rawHostTok), now, now, uc, rawHostTok),
      ]);
      if (results[0].meta?.changes !== 1) return errResp(400, 'APPROVE_FAILED', 'device code already processed or expired');
      return jsonResp({ host: { id: hostId, name, hostname: rec.hostname, os: rec.os, arch: rec.arch } }, 200, corsHeaders);
    }

    if (p === '/api/hub/v1/device/poll' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const hash = await sha256Hex(body.device_code || '');
      const rec = await env.DB.prepare(
        'SELECT status, approved_host_id, issued_raw_host_token, approved_username, expires_at FROM hub_device_codes WHERE device_code_hash = ?',
      )
        .bind(hash)
        .first();
      if (!rec) return errResp(404, 'NOT_FOUND', 'unknown device code');
      if (Date.now() > Number(rec.expires_at)) return jsonResp({ status: 'expired' }, 200, corsHeaders);
      if (rec.status === 'approved' && rec.issued_raw_host_token) {
        const claimed = await env.DB.prepare("UPDATE hub_device_codes SET issued_raw_host_token = '' WHERE device_code_hash = ? AND issued_raw_host_token = ?").bind(hash, rec.issued_raw_host_token).run();
        if (claimed.meta?.changes !== 1) rec.issued_raw_host_token = '';
      }
      return jsonResp(
        {
          status: rec.status,
          host_id: rec.approved_host_id,
          host_token: rec.issued_raw_host_token,
          owner_username: rec.approved_username,
        },
        200,
        corsHeaders,
      );
    }

    if (p === '/api/hub/v1/host/invites' && req.method === 'POST') {
      const host = await authenticateHost(req, env);
      if (!host) return errResp(401, 'INVALID_HOST_TOKEN', 'valid host token required');
      const inv = randomToken('thi_', 24);
      const now = Date.now();
      const exp = now + 10 * 60 * 1000;
      await env.DB.prepare('INSERT INTO hub_invites (token_hash, host_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
        .bind(await sha256Hex(inv), host.id, exp, now)
        .run();
      return jsonResp(
        {
          invite_token: inv,
          host_id: host.id,
          host_name: host.name,
          public_key: host.public_key,
          expires_at: exp,
        },
        200,
        corsHeaders,
      );
    }

    if (p === '/api/hub/v1/pair/redeem' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const invHash = await sha256Hex(body.invite_token || '');
      const inv = await env.DB.prepare('SELECT host_id, expires_at FROM hub_invites WHERE token_hash = ?').bind(invHash).first();
      if (!inv) return errResp(401, 'INVALID_INVITE', 'invalid or already used QR invite');
      const consumed = await env.DB.prepare('DELETE FROM hub_invites WHERE token_hash = ?').bind(invHash).run();
      if (consumed.meta?.changes !== 1) return errResp(401, 'INVALID_INVITE', 'invalid or already used QR invite');
      if (Date.now() > Number(inv.expires_at)) return errResp(401, 'INVALID_INVITE', 'QR invite expired');

      const host = await env.DB.prepare(
        'SELECT id, name, hostname, os, arch, version, public_key, last_seen_at FROM hub_hosts WHERE id = ?',
      )
        .bind(inv.host_id)
        .first();
      if (!host) return errResp(404, 'NOT_FOUND', 'host not found');

      const devId = 'dev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const resumeTok = randomToken('thr_', 32);
      const now = Date.now();
      await env.DB.prepare(
        'INSERT INTO hub_paired_devices (id, host_id, device_name, resume_token_hash, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(devId, host.id, (body.device_name || 'Mobile Device').trim(), await sha256Hex(resumeTok), now, now)
        .run();
      const live = await getLiveHostStatus(env, host.id);
      return jsonResp(
        {
          device_id: devId,
          resume_token: resumeTok,
          host: { ...host, online: Boolean(live.online), active_terminals: live.active_terminals || 0 },
        },
        201,
        corsHeaders,
      );
    }

    if (p === '/api/hub/v1/hosts/query' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const auth = await currentUser(req, env);
      const byId = new Map();
      const revoked = [];

      const mergeHost = (h, via) => {
        const cur = byId.get(h.id);
        if (cur) {
          if (!cur.access_via.includes(via)) cur.access_via.push(via);
          return;
        }
        byId.set(h.id, { ...h, access_via: [via] });
      };

      if (auth) {
        const { results } = await env.DB.prepare(
          'SELECT id, name, hostname, os, arch, version, public_key, last_seen_at FROM hub_hosts WHERE user_id = ? ORDER BY last_seen_at DESC',
        )
          .bind(auth.user.id)
          .all();
        for (const r of results || []) mergeHost(r, 'account');
      }

      for (const rawTok of body.resume_tokens || []) {
        if (!rawTok) continue;
        const row = await env.DB.prepare(
          `SELECT h.id, h.name, h.hostname, h.os, h.arch, h.version, h.public_key, h.last_seen_at
           FROM hub_paired_devices d JOIN hub_hosts h ON h.id = d.host_id
           WHERE d.resume_token_hash = ?`,
        )
          .bind(await sha256Hex(rawTok))
          .first();
        if (!row) {
          revoked.push(rawTok);
        } else {
          mergeHost(row, 'qr');
        }
      }

      const hosts = Array.from(byId.values());
      await Promise.all(
        hosts.map(async (h) => {
          const live = await getLiveHostStatus(env, h.id);
          h.online = Boolean(live.online);
          h.active_terminals = live.active_terminals || 0;
          if (live.version) h.version = live.version;
        }),
      );
      return jsonResp({ hosts, revoked_tokens: revoked }, 200, corsHeaders);
    }

    if (p.startsWith('/api/hub/v1/hosts/') && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const auth = await currentUser(req, env);
      if (!auth) return errResp(401, 'UNAUTHORIZED', 'login required');
      const hostId = p.slice('/api/hub/v1/hosts/'.length);
      if (req.method === 'PATCH') {
        const body = await req.json().catch(() => ({}));
        await env.DB.prepare('UPDATE hub_hosts SET name = ? WHERE id = ? AND user_id = ?')
          .bind((body.name || '').trim(), hostId, auth.user.id)
          .run();
        return jsonResp({ ok: true }, 200, corsHeaders);
      }
      await env.DB.prepare('DELETE FROM hub_hosts WHERE id = ? AND user_id = ?').bind(hostId, auth.user.id).run();
      await env.SIGNAL_ROOM.get(env.SIGNAL_ROOM.idFromName(hostId)).fetch(new Request('https://do.internal/revoke',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})}));
      return jsonResp({ deleted: hostId }, 200, corsHeaders);
    }

    if((p==='/api/hub/v1/host/devices' && req.method==='GET') || (p.startsWith('/api/hub/v1/host/devices/') && req.method==='DELETE')) {
      let host=await authenticateHost(req,env);
      if(!host){const auth=await currentUser(req,env);if(auth)host=await env.DB.prepare('SELECT id FROM hub_hosts WHERE id=? AND user_id=?').bind(url.searchParams.get('host_id')||'',auth.user.id).first();}
      if(!host)return errResp(401,'UNAUTHORIZED','Host authorization required');
      if(req.method==='GET'){const {results}=await env.DB.prepare('SELECT id,device_name,last_seen_at,created_at FROM hub_paired_devices WHERE host_id=?').bind(host.id).all();return jsonResp({items:results||[]},200,corsHeaders);}
      const deviceId=decodeURIComponent(p.split('/').pop());
      if(!deviceId || deviceId.length>128)return errResp(400,'INVALID_DEVICE','Device id required');
      await env.DB.prepare('DELETE FROM hub_paired_devices WHERE host_id=? AND id=?').bind(host.id,deviceId).run();
      await env.SIGNAL_ROOM.get(env.SIGNAL_ROOM.idFromName(host.id)).fetch(new Request('https://do.internal/revoke',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceId})}));
      return jsonResp({revoked:deviceId},200,corsHeaders);
    }
    if (p === '/api/hub/v1/ws/host') {
      const host = await authenticateHost(req, env);
      if (!host) return errResp(401, 'INVALID_HOST_TOKEN', 'valid host token required');
      await env.DB.prepare('UPDATE hub_hosts SET last_seen_at = ? WHERE id = ?').bind(Date.now(), host.id).run();
      const id = env.SIGNAL_ROOM.idFromName(host.id);
      const stub = env.SIGNAL_ROOM.get(id);
      const doUrl = new URL('https://do.internal/host');
      return stub.fetch(new Request(doUrl.toString(), req));
    }

    if (p === '/api/hub/v1/ws/signal') {
      if (origin) {
        let allowed = false;
        try {
          const parsed = new URL(origin);
          allowed = (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash &&
            (parsed.host.toLowerCase() === url.host.toLowerCase() ||
              env.TAKO_HUB_CORS_ORIGIN === '*' || env.TAKO_HUB_CORS_ORIGIN?.toLowerCase() === origin.toLowerCase());
        } catch {}
        if (!allowed) return errResp(403, 'INVALID_ORIGIN', 'WebSocket origin is not allowed');
      }
      const hostId = (url.searchParams.get('host_id') || '').trim();
      const resumeTok = (url.searchParams.get('resume_token') || '').trim();
      const auth = await currentUser(req, env);

      let clientLabel = '';
      let clientDeviceId = '';
      if (auth) {
        const own = await env.DB.prepare('SELECT id FROM hub_hosts WHERE id = ? AND user_id = ?')
          .bind(hostId, auth.user.id)
          .first();
        if (own) clientLabel = 'Account Owner';
      }
      if (!clientLabel && resumeTok.startsWith('thr_')) {
        const dev = await env.DB.prepare(
          'SELECT id, device_name FROM hub_paired_devices WHERE host_id = ? AND resume_token_hash = ?',
        )
          .bind(hostId, await sha256Hex(resumeTok))
          .first();
        if (dev) {
          clientLabel = dev.device_name;
          clientDeviceId = dev.id;
          await env.DB.prepare('UPDATE hub_paired_devices SET last_seen_at = ? WHERE id = ?')
            .bind(Date.now(), dev.id)
            .run();
        }
      }
      if (!clientLabel) return errResp(401, 'DEVICE_REVOKED', 'not authorized for this host');

      const id = env.SIGNAL_ROOM.idFromName(hostId);
      const stub = env.SIGNAL_ROOM.get(id);
      const doUrl = new URL('https://do.internal/client');
      doUrl.searchParams.set('label', clientLabel);
      doUrl.searchParams.set('device',clientDeviceId);
      return stub.fetch(new Request(doUrl.toString(), req));
    }

  return errResp(404, 'NOT_FOUND', 'unknown hub endpoint');
}

// Durable Object using WebSocket Hibernation API (nearly $0 idle cost per connected PC!)
export class TakoHostSignalRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  getHostSocket() {
    const sockets = this.ctx.getWebSockets('host');
    return sockets.find(socket => socket.readyState === 1) || null;
  }

  getClientSocket(sessionId) {
    const sockets = this.ctx.getWebSockets(`client:${sessionId}`);
    return sockets.find(socket => socket.readyState === 1) || null;
  }

  async fetch(req) {
    const url = new URL(req.url);
    if(url.pathname==='/revoke' && req.method==='POST') {
      const {deviceId}=await req.json();
      for(const socket of this.ctx.getWebSockets()) {
        const att=socket.deserializeAttachment()||{};
        if(att.role==='client' && (!deviceId || att.deviceId===deviceId)) {
          try {this.getHostSocket()?.send(JSON.stringify({type:'relay.close',session_id:att.sessionId}));socket.close(1008,'device revoked');}catch{}
        }
      }
      return jsonResp({ok:true});
    }
    if (url.pathname === '/status') {
      const hostWs = this.getHostSocket();
      const att = hostWs ? hostWs.deserializeAttachment() || {} : {};
      return jsonResp({
        online: Boolean(hostWs),
        active_terminals: att.active_terminals || 0,
        version: att.version || '',
      });
    }

    if (url.pathname === '/host') {
      if (this.getHostSocket()) {
        for (const socket of this.ctx.getWebSockets()) {
          if (socket.deserializeAttachment()?.role === 'client') {
            try { socket.close(1012, 'host reconnected'); } catch {}
          }
        }
      }
      for (const old of this.ctx.getWebSockets('host')) {
        try {
          old.close(1001, 'replaced');
        } catch {}
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, ['host']);
      server.serializeAttachment({ role: 'host', active_terminals: 0, version: '' });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/client') {
      const hostWs = this.getHostSocket();
      if (!hostWs) {
        return errResp(409, 'HOST_OFFLINE', 'target computer is currently offline');
      }
      const policy=await relaySettings(this.env);
      const sessionId = 'sig_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
      const label = url.searchParams.get('label') || 'Remote Client';
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, [`client:${sessionId}`]);
      server.serializeAttachment({ role: 'client', sessionId, label, deviceId:url.searchParams.get('device')||'' });
      server.send(
        JSON.stringify({
          type: 'signal.ready',
          session_id: sessionId,
          ice_servers: DEFAULT_ICE_SERVERS,
          relay_supported: policy.enabled && hostWs.deserializeAttachment()?.relay_version === 1,
          relay_settings: policy,
          routes_supported: hostWs.deserializeAttachment()?.routes_version === 1,
        }),
      );
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws, message) {
    if(ws.readyState!==1)return;
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    if (text.length > 196608) { ws.close(1009, "message too large"); return; }
    let env;
    try {
      env = JSON.parse(text);
    } catch {
      return;
    }
    if (!env || typeof env !== 'object' || typeof env.type !== 'string') return;
    const att = ws.deserializeAttachment() || {};
    if (['signal.offer','signal.answer','signal.error','relay.offer','relay.answer','relay.error'].includes(env.type)) {
      console.log(JSON.stringify({event:'hub.handshake',role:att.role,type:env.type,host_socket:Boolean(this.getHostSocket())}));
    }
    const relayTypes = ['relay.offer','relay.answer','relay.data','relay.error','relay.close','route.offer','route.answer'];
    if (!relayTypes.includes(env.type) && text.length > 65536) return;
    if (env.type === 'relay.data' && (typeof env.payload !== 'string' || env.payload.length > 175000 || !Number.isSafeInteger(env.counter) || env.counter < 1)) { ws.close(1008, 'invalid relay frame'); return; }
    if (att.role === 'host') {
      if (env.type === 'presence') {
        ws.serializeAttachment({
          ...att,
          active_terminals: env.active_terminals || 0,
          relay_version: env.relay_version === 1 ? 1 : 0,
          routes_version: env.routes_version === 1 ? 1 : 0,
          version: env.version || att.version || '',
        });
        ws.send(JSON.stringify({type:'relay.policy',relay_settings:await relaySettings(this.env)}));
      } else if (
        (['signal.answer','signal.candidate','signal.error','relay.answer','relay.data','relay.error','route.answer'].includes(env.type)) &&
        env.session_id
      ) {
        const clientWs = this.getClientSocket(env.session_id);
        if (clientWs) clientWs.send(JSON.stringify(env));
      }
    } else if (att.role === 'client') {
      if (['signal.offer','signal.candidate','relay.offer','relay.data','relay.close','route.offer'].includes(env.type)) {
        const hostWs = this.getHostSocket();
        if (!hostWs) {
          ws.send(JSON.stringify({ type: 'signal.error', session_id: att.sessionId, error: 'host went offline' }));
          return;
        }
        if(env.type==='relay.offer'){
          const policy=await relaySettings(this.env);
          if(!policy.enabled){ws.send(JSON.stringify({type:'relay.error',error:'Hub relay disabled by administrator'}));return;}
          env.relay_settings=policy;
        }else delete env.relay_settings;
        env.session_id = att.sessionId;
        env.client_device_name = att.label;
        hostWs.send(JSON.stringify(env));
      }
    }
  }

  async webSocketError(ws) { await this.webSocketClose(ws); }

  async webSocketClose(ws) {
    const att = ws.deserializeAttachment() || {};
    if (att.role === 'client') {
      try { this.getHostSocket()?.send(JSON.stringify({type:'relay.close',session_id:att.sessionId})); } catch {}
    } else if (att.role === 'host') {
      const active = this.getHostSocket();
      if (!active || active === ws || active.readyState !== 1) {
        for (const client of this.ctx.getWebSockets()) {
          if (client.deserializeAttachment()?.role === 'client') { try {client.close(1012,'host disconnected');}catch{} }
        }
      }
    }
    try {
      ws.close();
    } catch {}
  }
}
