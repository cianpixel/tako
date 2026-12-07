import { HubRelaySettingsDialog } from './HubRelaySettingsDialog';
import { HubPortalLayout } from './HubPortalLayout';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Computer, Github, KeyRound, Loader2, Lock, X } from 'lucide-react';
import { HubPortalDialog, HubField } from './HubPortalDialog';
import {
  clearPairOfferFromLocation,
  extractPairOfferFromLocation,
  hubApi,
  loadClientCustomICEServers,
  normalizeOrigin,
  removeQRCredential,
  saveClientCustomICEServers,
  type HubHostInfo,
  type HubICEServer,
  type HubPublicConfig,
  type HubUser,
} from '../p2p/hubStore';
import { p2pSession, type ActiveP2PHostState } from '../p2p/p2pSession';

function detectDefaultDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Remote Browser';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone Browser';
  if (/iPad/i.test(ua)) return 'iPad Browser';
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/Macintosh/i.test(ua)) return 'Mac Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Linux/i.test(ua)) return 'Linux Browser';
  return 'Remote Browser';
}

interface HubPortalScreenProps {
  p2pState: ActiveP2PHostState;
}

export const HubPortalScreen: React.FC<HubPortalScreenProps> = ({ p2pState }) => {
  const initialHubOrigin = useMemo(() => {
    const sp = new URLSearchParams(window.location.search);
    const fromQuery = sp.get('hub');
    if (fromQuery) return normalizeOrigin(fromQuery);
    const pairOffer = extractPairOfferFromLocation();
    if (pairOffer?.hub) return normalizeOrigin(pairOffer.hub);
    return window.location.origin;
  }, []);

  const [hubOrigin] = useState<string>(initialHubOrigin);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('link') && !window.location.hash.includes('pair='))
      p2pSession.restoreSavedHost();
  }, []);
  const [isAdmin, setIsAdmin] = useState(false);
  const [relaySettingsOpen, setRelaySettingsOpen] = useState(false);
  const [hubConfig, setHubConfig] = useState<HubPublicConfig | null>(null);
  const [user, setUser] = useState<HubUser | null>(null);
  const [hosts, setHosts] = useState<HubHostInfo[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [portalBanner, setPortalBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [justPairedHostId, setJustPairedHostId] = useState<string | null>(null);

  // Auth & Settings Modals
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [credModalOpen, setCredModalOpen] = useState(false);
  const [currPassInput, setCurrPassInput] = useState('');
  const [newUserInput, setNewUserInput] = useState('');
  const [newPassInput, setNewPassInput] = useState('');
  const [credBusy, setCredBusy] = useState(false);
  const [credMsg, setCredMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [turnModalOpen, setTurnModalOpen] = useState(false);
  const [turnUrlInput, setTurnUrlInput] = useState(
    () => loadClientCustomICEServers()[0]?.urls?.[0] || '',
  );
  const [turnUserInput, setTurnUserInput] = useState(
    () => loadClientCustomICEServers()[0]?.username || '',
  );
  const [turnPassInput, setTurnPassInput] = useState(
    () => loadClientCustomICEServers()[0]?.credential || '',
  );

  // Device Link Flow (?link=ABCD-1234)
  const [pendingLinkCode, setPendingLinkCode] = useState<string | null>(() => {
    const sp = new URLSearchParams(window.location.search);
    return sp.get('link')?.trim().toUpperCase() || null;
  });
  const [linkInfo, setLinkInfo] = useState<{
    user_code: string;
    hostname: string;
    os: string;
    arch: string;
    version: string;
    status: string;
  } | null>(null);
  const [linkDisplayName, setLinkDisplayName] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const refreshPortalData = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const [cfg, meRes, mergedHosts] = await Promise.all([
          hubApi.probeConfig(hubOrigin),
          hubApi.me(hubOrigin).catch(() => ({ authenticated: false, user: undefined })),
          hubApi.queryMergedHosts(hubOrigin).catch(() => [] as HubHostInfo[]),
        ]);
        if (cfg) setHubConfig(cfg);
        setUser(meRes.authenticated && meRes.user ? meRes.user : null);
        setIsAdmin(meRes.authenticated && 'is_admin' in meRes && meRes.is_admin === true);
        setHosts(mergedHosts);
      } finally {
        setLoadingInitial(false);
        setRefreshing(false);
      }
    },
    [hubOrigin],
  );

  // Redeem #pair=<offer> QR code automatically on mount & hashchange (zero login needed!)
  useEffect(() => {
    let cancelled = false;
    const processPairHash = async () => {
      const offer = extractPairOfferFromLocation();
      if (!offer) return;
      clearPairOfferFromLocation();
      try {
        const res = await hubApi.redeemQRInvite(
          offer.hub || hubOrigin,
          offer.inviteToken,
          detectDefaultDeviceLabel(),
          {hostId:offer.hostId,pubKey:offer.pubKey},
        );
        if (cancelled) return;
        setJustPairedHostId(res.host.id);
        setPortalBanner({
          tone: 'ok',
          text: `Paired with "${res.host.name}"! Select the computer below to open your workspace.`,
        });
        await refreshPortalData(true);
      } catch (err) {
        if (cancelled) return;
        setPortalBanner({
          tone: 'err',
          text: err instanceof Error ? `QR Pairing failed: ${err.message}` : 'QR Pairing failed',
        });
      }
    };

    void processPairHash();
    const onHashChange = () => void processPairHash();
    window.addEventListener('hashchange', onHashChange);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [hubOrigin, refreshPortalData]);

  // Initial load + 8-second live status refresh
  useEffect(() => {
    void refreshPortalData(false);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshPortalData(true);
      }
    }, 8000);
    return () => window.clearInterval(id);
  }, [refreshPortalData]);

  // Handle ?link=ABCD-1234 PC approval flow
  useEffect(() => {
    if (!pendingLinkCode || loadingInitial) return;
    if (!user) {
      setLoginModalOpen(true);
      return;
    }
    let cancelled = false;
    setLinkError(null);
    hubApi
      .getDeviceLinkInfo(hubOrigin, pendingLinkCode)
      .then((info) => {
        if (cancelled) return;
        setLinkInfo(info);
        setLinkDisplayName(info.hostname || 'My PC');
      })
      .catch((err) => {
        if (cancelled) return;
        setLinkError(err instanceof Error ? err.message : 'Invalid or expired link code');
      });
    return () => {
      cancelled = true;
    };
  }, [pendingLinkCode, user, loadingInitial, hubOrigin]);

  const clearLinkParam = () => {
    setPendingLinkCode(null);
    setLinkInfo(null);
    setLinkError(null);
    const sp = new URLSearchParams(window.location.search);
    sp.delete('link');
    const qs = sp.toString();
    window.history.replaceState(
      null,
      '',
      window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash,
    );
  };

  const handleApprovePC = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingLinkCode) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const res = await hubApi.approveDeviceLink(
        hubOrigin,
        pendingLinkCode,
        linkDisplayName.trim() || linkInfo?.hostname || 'My PC',
      );
      clearLinkParam();
      setPortalBanner({
        tone: 'ok',
        text: `Computer "${res.host.name}" is now linked to your Hub account!`,
      });
      await refreshPortalData(true);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Failed to approve computer');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usernameInput.trim() || !passwordInput) return;
    setAuthBusy(true);
    setAuthError(null);
    try {
      await hubApi.login(hubOrigin, usernameInput.trim(), passwordInput);
      setPasswordInput('');
      setLoginModalOpen(false);
      await refreshPortalData(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await hubApi.logout(hubOrigin);
    setUser(null);
    await refreshPortalData(true);
  };

  const handleUpdateCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setCredBusy(true);
    setCredMsg(null);
    try {
      const res = await hubApi.updateCredentials(
        hubOrigin,
        currPassInput,
        newUserInput.trim(),
        newPassInput,
      );
      setUser(res.user);
      setCurrPassInput('');
      setNewPassInput('');
      setCredMsg({ tone: 'ok', text: 'Account credentials updated.' });
      setTimeout(() => setCredModalOpen(false), 900);
    } catch (err) {
      setCredMsg({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to update credentials',
      });
    } finally {
      setCredBusy(false);
    }
  };

  const handleSaveClientTurn = (e: React.FormEvent) => {
    e.preventDefault();
    const u = turnUrlInput.trim();
    if (!u) {
      saveClientCustomICEServers([]);
    } else {
      const entry: HubICEServer = {
        urls: u
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        ...(turnUserInput.trim() ? { username: turnUserInput.trim() } : {}),
        ...(turnPassInput ? { credential: turnPassInput } : {}),
      };
      saveClientCustomICEServers([entry]);
    }
    setTurnModalOpen(false);
    setPortalBanner({
      tone: 'ok',
      text: u
        ? 'Saved custom TURN/STUN server for this browser.'
        : 'Using the default connection settings for this browser.',
    });
  };

  const handleConnectHost = async (host: HubHostInfo) => {
    if (!host.online) return;
    setPortalBanner(null);
    try {
      await p2pSession.connect(hubOrigin, host);
    } catch (err) {
      setPortalBanner({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Connection failed',
      });
    }
  };

  const [hostEdit, setHostEdit] = useState<{ host: HubHostInfo; kind: 'rename' | 'remove' } | null>(
    null,
  );
  const [hostName, setHostName] = useState('');
  const [hostBusy, setHostBusy] = useState(false);
  const hostBusyRef = React.useRef(false);
  const [hostError, setHostError] = useState('');
  const handleRenameHost = (host: HubHostInfo, event: React.MouseEvent) => {
    event.stopPropagation();
    setHostError('');
    setHostName(host.name);
    setHostEdit({ host, kind: 'rename' });
  };
  const handleRemoveHost = (host: HubHostInfo, event: React.MouseEvent) => {
    event.stopPropagation();
    setHostError('');
    setHostEdit({ host, kind: 'remove' });
  };
  const handleHostSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!hostEdit || hostBusyRef.current) return;
    hostBusyRef.current = true;
    setHostBusy(true);
    setHostError('');
    try {
      const { host, kind } = hostEdit;
      if (kind === 'rename') {
        if (!hostName.trim()) return;
        await hubApi.renameHost(hubOrigin, host.id, hostName.trim());
      } else {
        if (host.access_via?.includes('account') && user)
          await hubApi.deleteHost(hubOrigin, host.id);
        removeQRCredential(hubOrigin, host.id);
      }
      await refreshPortalData(true);
      setHostEdit(null);
    } catch (error) {
      setHostError(
        error instanceof Error ? error.message : 'Could not update computer. Try again.',
      );
    } finally {
      hostBusyRef.current = false;
      setHostBusy(false);
    }
  };

  const sortedHosts = useMemo(() => {
    return [...hosts].sort((a, b) => {
      if (a.id === justPairedHostId && b.id !== justPairedHostId) return -1;
      if (b.id === justPairedHostId && a.id !== justPairedHostId) return 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return b.last_seen_at - a.last_seen_at;
    });
  }, [hosts, justPairedHostId]);

  const isConnectingP2P =
    p2pState.phase === 'signaling' ||
    p2pState.phase === 'punching' ||
    p2pState.phase === 'relaying' ||
    p2pState.phase === 'syncing-ui' ||
    p2pState.phase === 'reconnecting';
  const hasCustomTurn = loadClientCustomICEServers().length > 0;

  return (
    <div className="hub-portal">
      <HubPortalLayout
        user={user}
        isAdmin={isAdmin}
        hosts={sortedHosts}
        config={hubConfig}
        loading={loadingInitial}
        refreshing={refreshing}
        connectingHostId={isConnectingP2P ? p2pState.host?.id : undefined}
        justPairedHostId={justPairedHostId}
        hasCustomTurn={hasCustomTurn}
        banner={portalBanner}
        onDismissBanner={() => setPortalBanner(null)}
        onRefresh={() => void refreshPortalData(false)}
        onConnect={(host) => void handleConnectHost(host)}
        onRename={(host, event) => void handleRenameHost(host, event)}
        onRemove={(host, event) => void handleRemoveHost(host, event)}
        onLogin={() => {
          setAuthError(null);
          setLoginModalOpen(true);
        }}
        onLogout={() => void handleLogout()}
        onAccount={() => {
          if (!user) return;
          setNewUserInput(user.username);
          setCredMsg(null);
          setCredModalOpen(true);
        }}
        onNetwork={() => setTurnModalOpen(true)}
        onRelay={() => setRelaySettingsOpen(true)}
      >
        {/* Device Link Approval Card (?link=ABCD-1234) */}
        {pendingLinkCode && user && (
          <div className="rounded-xl border border-emerald-500/35 bg-[var(--bg-surface)] p-5 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300">
                  <Computer className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Approve Computer Link Request
                  </h2>
                  <p className="text-xs text-[#a3a3a3]">
                    Code{' '}
                    <span className="font-mono text-emerald-300 font-semibold">
                      {pendingLinkCode}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={clearLinkParam}
                className="p-1 text-[#8a8a8a] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {linkError ? (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {linkError}
              </div>
            ) : !linkInfo ? (
              <div className="flex items-center gap-2 text-xs text-[#a3a3a3]">
                <Loader2 className="w-4 h-4 animate-spin" /> Loading computer details...
              </div>
            ) : (
              <form onSubmit={handleApprovePC} className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs bg-[#1b1b1b] p-3 rounded-xl border border-white/[0.06]">
                  <div>
                    <div className="text-[10px] uppercase text-[#7a7a7a]">Hostname</div>
                    <div className="font-medium text-[#e5e5e5] truncate">{linkInfo.hostname}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[#7a7a7a]">Platform</div>
                    <div className="font-medium text-[#e5e5e5]">
                      {linkInfo.os}/{linkInfo.arch}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-[#7a7a7a]">Tako Daemon</div>
                    <div className="font-medium text-[#e5e5e5]">{linkInfo.version || 'latest'}</div>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-[#a3a3a3]">Display Name on Hub</label>
                  <input
                    type="text"
                    value={linkDisplayName}
                    onChange={(e) => setLinkDisplayName(e.target.value)}
                    placeholder="Workstation / Home PC"
                    className="w-full rounded-lg border border-white/[0.12] bg-[#0f0f0f] px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={clearLinkParam}
                    className="px-3 py-2 rounded-lg border border-white/[0.1] text-xs text-[#cfcfcf] hover:bg-white/[0.05] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={linkBusy}
                    className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-[#09150e] font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {linkBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Approve & Link PC
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* Active P2P Handshake Progress Card */}
        {isConnectingP2P && p2pState.host && (
          <div className="rounded-xl border border-white/[0.12] bg-[var(--bg-surface)] p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Loader2 className="w-5 h-5 text-emerald-400 animate-spin shrink-0" />
                <div>
                  <div className="text-sm font-medium text-white">
                    Connecting to {p2pState.host.name}...
                  </div>
                  <div className="text-xs text-[#9e9e9e]">
                    {p2pState.phase === 'signaling'
                      ? 'Finding your PC...'
                      : p2pState.phase === 'relaying'
                        ? 'Direct connection unavailable. Connecting securely through Hub...'
                        : p2pState.phase === 'punching'
                          ? 'Opening a direct connection...'
                          : 'Loading your workspace...'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => p2pSession.disconnect()}
                className="px-2.5 py-1.5 rounded-lg border border-white/[0.1] text-xs text-[#cfcfcf] hover:bg-white/[0.06] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </HubPortalLayout>

      {hostEdit && (
        <HubPortalDialog
          variant={hostEdit.kind === 'remove' ? 'confirm' : 'form'}
          title={hostEdit.kind === 'rename' ? 'Rename computer' : `Remove "${hostEdit.host.name}"?`}
          description={
            hostEdit.kind === 'rename'
              ? 'Choose a name for this computer.'
              : hostEdit.host.access_via?.includes('account') && user
                ? 'This unlinks the computer from your Hub account and revokes its QR pairings.'
                : 'This removes the saved pairing from this browser.'
          }
          busy={hostBusy}
          onClose={() => setHostEdit(null)}
          onSubmit={handleHostSubmit}
          footer={
            <>
              <button
                type="button"
                className="hub-button"
                disabled={hostBusy}
                onClick={() => setHostEdit(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`hub-button ${hostEdit.kind === 'remove' ? 'hub-destructive' : 'hub-primary'}`}
                disabled={
                  hostBusy ||
                  (hostEdit.kind === 'rename' &&
                    (!hostName.trim() || hostName.trim() === hostEdit.host.name))
                }
              >
                {hostBusy && <Loader2 size={14} className="animate-spin" />}
                {hostEdit.kind === 'rename' ? 'Save' : 'Remove computer'}
              </button>
            </>
          }
        >
          {hostEdit.kind === 'rename' && (
            <HubField
              label="Computer name"
              value={hostName}
              onChange={(event) => setHostName(event.target.value)}
              required
            />
          )}
          {hostError && (
            <p role="alert" className="hub-form-notice is-error">
              {hostError}
            </p>
          )}
        </HubPortalDialog>
      )}

      {loginModalOpen && (
        <HubPortalDialog
          title={pendingLinkCode ? 'Sign in to approve computer' : 'Sign in to Tako Hub'}
          description="Access computers linked to your Hub account."
          busy={authBusy}
          onClose={() => setLoginModalOpen(false)}
          onSubmit={handleLogin}
          footer={
            <>
              <button
                type="button"
                className="hub-button"
                disabled={authBusy}
                onClick={() => setLoginModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="hub-button hub-primary"
                disabled={authBusy || !usernameInput.trim() || !passwordInput}
              >
                {authBusy ? <Loader2 size={14} className="animate-spin" /> : <Lock size={14} />}Sign
                in
              </button>
            </>
          }
        >
          {authError && (
            <p role="alert" className="hub-form-notice is-error">
              {authError}
            </p>
          )}
          <HubField
            label="Username"
            autoComplete="username"
            required
            value={usernameInput}
            onChange={(event) => setUsernameInput(event.target.value)}
            placeholder="Your username"
          />
          <HubField
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            value={passwordInput}
            onChange={(event) => setPasswordInput(event.target.value)}
            placeholder="Enter your password"
          />
          {hubConfig?.github_enabled && (
            <div className="hub-auth-alternative">
              <a
                className="hub-button"
                href={`${hubOrigin}/api/hub/v1/auth/github/start?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`}
              >
                <Github size={16} />
                Continue with GitHub
              </a>
            </div>
          )}
          <p className="hub-form-notice">
            Your QR-paired computers stay available when you sign in.
          </p>
        </HubPortalDialog>
      )}

      {credModalOpen && user && (
        <HubPortalDialog
          title="Account security"
          description="Update your Hub username or password."
          busy={credBusy}
          onClose={() => setCredModalOpen(false)}
          onSubmit={handleUpdateCredentials}
          footer={
            <>
              <button
                type="button"
                className="hub-button"
                disabled={credBusy}
                onClick={() => setCredModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="hub-button hub-primary" disabled={credBusy}>
                {credBusy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                Save changes
              </button>
            </>
          }
        >
          {credMsg && (
            <p
              role="status"
              className={`hub-form-notice ${credMsg.tone === 'err' ? 'is-error' : 'is-success'}`}
            >
              {credMsg.text}
            </p>
          )}
          {user.auth_provider === 'password' && (
            <HubField
              label="Current password"
              type="password"
              autoComplete="current-password"
              required
              value={currPassInput}
              onChange={(event) => setCurrPassInput(event.target.value)}
            />
          )}
          <HubField
            label="Username"
            autoComplete="username"
            value={newUserInput}
            onChange={(event) => setNewUserInput(event.target.value)}
          />
          <HubField
            label="New password (optional)"
            type="password"
            autoComplete="new-password"
            minLength={8}
            placeholder="Leave blank to keep your password"
            value={newPassInput}
            onChange={(event) => setNewPassInput(event.target.value)}
          />
        </HubPortalDialog>
      )}

      {relaySettingsOpen && isAdmin && (
        <HubRelaySettingsDialog
          settings={hubConfig?.relay_settings}
          onClose={() => setRelaySettingsOpen(false)}
          onSave={async (settings) => {
            const response = await hubApi.saveRelaySettings(hubOrigin, settings);
            setHubConfig((previous) =>
              previous ? { ...previous, relay_settings: response.relay_settings } : previous,
            );
            setPortalBanner({
              tone: 'ok',
              text: 'Relay settings saved for new connections on this Hub.',
            });
          }}
        />
      )}

      {turnModalOpen && (
        <HubPortalDialog
          title="Advanced network settings"
          description="Optional TURN / STUN server for this browser. Tako automatically tries a direct connection, then Hub relay when available."
          onClose={() => setTurnModalOpen(false)}
          onSubmit={handleSaveClientTurn}
          footer={
            <>
              <button type="button" className="hub-button" onClick={() => setTurnModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="hub-button hub-primary">
                <Check size={14} />
                Save settings
              </button>
            </>
          }
        >
          <HubField
            label="TURN / STUN URL"
            placeholder="turn:turn.yourdomain.com:3478"
            value={turnUrlInput}
            onChange={(event) => setTurnUrlInput(event.target.value)}
          />
          <div className="hub-form-columns">
            <HubField
              label="Username"
              autoComplete="off"
              value={turnUserInput}
              onChange={(event) => setTurnUserInput(event.target.value)}
            />
            <HubField
              label="Credential"
              type="password"
              autoComplete="off"
              value={turnPassInput}
              onChange={(event) => setTurnPassInput(event.target.value)}
            />
          </div>
          <p className="hub-form-notice">
            Leave the URL empty to use the default connection settings.
          </p>
        </HubPortalDialog>
      )}
    </div>
  );
};
