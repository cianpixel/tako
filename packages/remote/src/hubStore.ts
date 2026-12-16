import type { RelaySettings } from './relaySettings';
// Tako Hub client API + Zero-Login QR Credential Vault (deduplicated cleanly by host_id)

export interface HubPublicConfig {
  relay_settings?: RelaySettings;
  is_tako_hub: boolean;
  version: string;
  allow_signup: boolean;
  github_enabled: boolean;
}

export interface HubUpdateInfo {
  current_version: string;
  latest_version: string;
  available: boolean;
  can_apply: boolean;
  size?: number;
  reason?: string;
  release_url: string;
}
export interface HubUpdateProgress {
  phase: 'idle' | 'downloading' | 'verifying' | 'restarting' | 'failed';
  downloaded: number;
  total: number;
}

export interface HubUser {
  id: string;
  username: string;
  auth_provider: string;
  created_at: number;
}

export interface HubHostInfo {
  id: string;
  name: string;
  hostname: string;
  os: string;
  arch: string;
  version: string;
  public_key: string;
  online: boolean;
  active_terminals: number;
  last_seen_at: number;
  access_via?: ('qr' | 'account')[];
}

export interface SavedQRHostCredential {
  hubOrigin: string;
  hostId: string;
  hostName: string;
  publicKey: string;
  resumeToken: string;
  deviceId: string;
  addedAt: number;
}

const QR_VAULT_STORAGE_KEY = 'tako_hub_qr_vault_v1';
const SESSION_TOKEN_PREFIX = 'tako_hub_sess_v1:';

export function normalizeOrigin(urlOrOrigin: string): string {
  const trimmed = urlOrOrigin.trim().replace(/\/+$/, '');
  if (!trimmed) return window.location.origin;
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    return u.origin;
  } catch {
    return window.location.origin;
  }
}

export function loadSavedQRCredentials(hubOrigin?: string): SavedQRHostCredential[] {
  try {
    const raw = localStorage.getItem(QR_VAULT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const norm = hubOrigin ? normalizeOrigin(hubOrigin) : null;
    return parsed.filter(
      (item): item is SavedQRHostCredential =>
        Boolean(item && item.hostId && item.resumeToken) &&
        (!norm || normalizeOrigin(item.hubOrigin) === norm),
    );
  } catch {
    return [];
  }
}

export function saveQRCredential(entry: SavedQRHostCredential): void {
  const all = loadSavedQRCredentials();
  const normOrigin = normalizeOrigin(entry.hubOrigin);
  const filtered = all.filter(
    (it) => !(normalizeOrigin(it.hubOrigin) === normOrigin && it.hostId === entry.hostId),
  );
  filtered.unshift({ ...entry, hubOrigin: normOrigin });
  try {
    localStorage.setItem(QR_VAULT_STORAGE_KEY, JSON.stringify(filtered));
  } catch {
    // ignore storage quota errors
  }
}

export function removeQRCredential(hubOrigin: string, hostId: string): void {
  const norm = normalizeOrigin(hubOrigin);
  const next = loadSavedQRCredentials().filter(
    (it) => !(normalizeOrigin(it.hubOrigin) === norm && it.hostId === hostId),
  );
  try {
    localStorage.setItem(QR_VAULT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function removeRevokedResumeTokens(hubOrigin: string, revokedTokens: string[]): void {
  if (!revokedTokens.length) return;
  const norm = normalizeOrigin(hubOrigin);
  const revokedSet = new Set(revokedTokens);
  const next = loadSavedQRCredentials().filter(
    (it) => !(normalizeOrigin(it.hubOrigin) === norm && revokedSet.has(it.resumeToken)),
  );
  try {
    localStorage.setItem(QR_VAULT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function getSavedHubSessionToken(hubOrigin: string): string {
  try {
    return localStorage.getItem(SESSION_TOKEN_PREFIX + normalizeOrigin(hubOrigin)) || '';
  } catch {
    return '';
  }
}

export function setSavedHubSessionToken(hubOrigin: string, token: string): void {
  try {
    const key = SESSION_TOKEN_PREFIX + normalizeOrigin(hubOrigin);
    if (token) localStorage.setItem(key, token);
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

async function hubFetch<T>(hubOrigin: string, path: string, init?: RequestInit): Promise<T> {
  const base = normalizeOrigin(hubOrigin);
  const sessTok = getSavedHubSessionToken(base);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(sessTok ? { Authorization: `Bearer ${sessTok}` } : {}),
    ...((init?.headers as Record<string, string>) || {}),
  };
  const res = await window.fetch(`${base}${path}`, {
    credentials: 'include',
    ...init,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && sessTok) {
      setSavedHubSessionToken(base, '');
    }
    const msg = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(msg) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data as T;
}

export const hubApi = {
  checkHubUpdate: (origin: string) => hubFetch<HubUpdateInfo>(origin, '/api/hub/v1/update'),
  hubUpdateProgress: (origin: string) => hubFetch<HubUpdateProgress>(origin, '/api/hub/v1/update/progress'),
  applyHubUpdate: (origin: string, version: string) => hubFetch<{ restarting: boolean; version: string }>(origin, '/api/hub/v1/update', { method: 'POST', body: JSON.stringify({ version }) }),
  saveRelaySettings: (origin:string,relay_settings:RelaySettings)=>hubFetch<{relay_settings:RelaySettings}>(origin,'/api/hub/v1/relay-settings',{method:'PUT',body:JSON.stringify(relay_settings)}),
  probeConfig: async (hubOrigin = window.location.origin): Promise<HubPublicConfig | null> => {
    try {
      const res = await window.fetch(`${normalizeOrigin(hubOrigin)}/api/hub/v1/config`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const data = (await res.json()) as HubPublicConfig;
      return data?.is_tako_hub ? data : null;
    } catch {
      return null;
    }
  },

  me: (hubOrigin = window.location.origin) =>
    hubFetch<{ authenticated: boolean; user?: HubUser; is_admin?: boolean }>(hubOrigin, '/api/hub/v1/me'),

  login: async (hubOrigin: string, username: string, password: string) => {
    const res = await hubFetch<{ user: HubUser; session_token: string }>(
      hubOrigin,
      '/api/hub/v1/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
    );
    if (res.session_token) {
      setSavedHubSessionToken(hubOrigin, res.session_token);
    }
    return res;
  },

  logout: async (hubOrigin: string) => {
    // Only logs out Hub account session — preserves all QR-paired resumeTokens!
    try {
      await hubFetch<{ ok: boolean }>(hubOrigin, '/api/hub/v1/auth/logout', { method: 'POST' });
    } finally {
      setSavedHubSessionToken(hubOrigin, '');
    }
  },

  updateCredentials: (
    hubOrigin: string,
    currentPassword: string,
    newUsername: string,
    newPassword: string,
  ) =>
    hubFetch<{ user: HubUser }>(hubOrigin, '/api/hub/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: currentPassword,
        new_username: newUsername,
        new_password: newPassword,
      }),
    }),

  getDeviceLinkInfo: (hubOrigin: string, userCode: string) =>
    hubFetch<{
      user_code: string;
      hostname: string;
      os: string;
      arch: string;
      version: string;
      status: string;
    }>(hubOrigin, `/api/hub/v1/device/info?${new URLSearchParams({ user_code: userCode })}`),

  approveDeviceLink: (hubOrigin: string, userCode: string, displayName: string) =>
    hubFetch<{ host: HubHostInfo }>(hubOrigin, '/api/hub/v1/device/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code: userCode, display_name: displayName }),
    }),

  redeemQRInvite: async (hubOrigin: string, inviteToken: string, deviceName: string, expected?: {hostId:string;pubKey?:string}, signal?: AbortSignal) => {
    const res = await hubFetch<{
      device_id: string;
      resume_token: string;
      host: HubHostInfo;
    }>(hubOrigin, '/api/hub/v1/pair/redeem', {
      method: 'POST',
      body: JSON.stringify({ invite_token: inviteToken, device_name: deviceName }),
      signal,
    });
    if(expected && (res.host.id!==expected.hostId || (expected.pubKey && res.host.public_key!==expected.pubKey))) {
      throw new Error('The PC identity does not match the scanned QR code.');
    }
    signal?.throwIfAborted();
    saveQRCredential({
      hubOrigin,
      hostId: res.host.id,
      hostName: res.host.name,
      publicKey: res.host.public_key,
      resumeToken: res.resume_token,
      deviceId: res.device_id,
      addedAt: Date.now(),
    });
    return res;
  },

  queryMergedHosts: async (hubOrigin: string, checkOnline = false): Promise<HubHostInfo[]> => {
    const qrList = loadSavedQRCredentials(hubOrigin);
    const resumeTokens = qrList.map((c) => c.resumeToken);
    const res = await hubFetch<{ hosts: HubHostInfo[]; revoked_tokens: string[] }>(
      hubOrigin,
      '/api/hub/v1/hosts/query',
      {
        method: 'POST',
        body: JSON.stringify({ resume_tokens: resumeTokens, check_online: checkOnline }),
      },
    );
    if (res.revoked_tokens?.length) {
      removeRevokedResumeTokens(hubOrigin, res.revoked_tokens);
    }
    return (res.hosts || []).map(host=>{try{const alias=localStorage.getItem('tako_hub_host_alias:'+normalizeOrigin(hubOrigin)+':'+host.id);return alias?{...host,name:alias}:host;}catch{return host;}});
  },

  renameHost: (hubOrigin: string, hostId: string, name: string) =>
    hubFetch<{ ok: boolean }>(hubOrigin, `/api/hub/v1/hosts/${encodeURIComponent(hostId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  deleteHost: (hubOrigin: string, hostId: string) =>
    hubFetch<{ deleted: string }>(hubOrigin, `/api/hub/v1/hosts/${encodeURIComponent(hostId)}`, {
      method: 'DELETE',
    }),
};

export interface ParsedQRPairOffer {
  hub: string;
  hostId: string;
  hostName?: string;
  inviteToken: string;
  pubKey?: string;
  exp?: number;
}

export function extractPairOfferFromLocation(): ParsedQRPairOffer | null {
  if (typeof window === 'undefined') return null;
  return parseQRPairOffer(window.location.hash, window.location.origin);
}

export function parseQRPairOffer(hash: string, origin: string): ParsedQRPairOffer | null {
  const match = /(?:^#|&)pair=([A-Za-z0-9_-]+)/.exec(hash);
  if (!match) return null;
  try {
    const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json = atob(padded);
    const parsed = JSON.parse(json) as ParsedQRPairOffer;
    if (!parsed?.inviteToken || !parsed?.hostId) return null;
    return {
      ...parsed,
      hub: parsed.hub ? normalizeOrigin(parsed.hub) : origin,
    };
  } catch {
    return null;
  }
}

export function clearPairOfferFromLocation(): void {
  if (typeof window === 'undefined') return;
  if (window.location.hash.includes('pair=')) {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }
}
