import {HubOverlayPresence} from './HubOverlayPresence';
import { HubRelaySettingsDialog } from './HubRelaySettingsDialog';
import { HubPortalLayout } from './HubPortalLayout';
import { HubCatalog } from './HubCatalog';
import { useHubComputers } from '../useHubComputers';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Computer, CodeXml, KeyRound, Loader2, Lock, X } from 'lucide-react';
import { HubPortalDialog, HubField } from './HubPortalDialog';
import {
  clearPairOfferFromLocation,
  extractPairOfferFromLocation,
  hubApi,
  normalizeOrigin,
  removeQRCredential,
  type HubHostInfo,
  type HubPublicConfig,
  type HubUser,
} from '@tako/remote/hubStore';
import { p2pSession, type ActiveP2PHostState } from '@tako/remote/p2pSession';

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
  const [isAdmin, setIsAdmin] = useState(false);
  const [relaySettingsOpen, setRelaySettingsOpen] = useState(false);
  const [hubConfig, setHubConfig] = useState<HubPublicConfig | null>(null);
  const [user, setUser] = useState<HubUser | null>(null);
  const [hosts, setHosts] = useState<HubHostInfo[]>([]);
  const [notificationTarget, setNotificationTarget] = useState<{hostId: string; terminalId: string} | null>(null);
  const catalog = useHubComputers(hubOrigin, hosts);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [portalBanner, setPortalBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    null,
  );
  useEffect(() => {
    if (p2pState.error) setPortalBanner({ tone: 'err', text: p2pState.error });
  }, [p2pState.error]);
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
  const [confirmPassInput, setConfirmPassInput] = useState('');
  const [credBusy, setCredBusy] = useState(false);
  const [credMsg, setCredMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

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

  const refreshGeneration = useRef(0);
  const manualRefresh = useRef(false);
  const refreshPortalData = useCallback(
    async (silent = false, checkOnline = false) => {
      if (silent && manualRefresh.current) return;
      const generation = ++refreshGeneration.current;
      if (checkOnline) manualRefresh.current = true;
      if (!silent) setRefreshing(true);
      try {
        const [cfg, meRes, mergedHosts] = await Promise.all([
          hubApi.probeConfig(hubOrigin),
          hubApi.me(hubOrigin).catch(() => null),
          hubApi.queryMergedHosts(hubOrigin, checkOnline).catch(() => null),
        ]);
        if (generation !== refreshGeneration.current) return;
        if (cfg) setHubConfig(cfg);
        if (meRes) {
          setUser(meRes.authenticated && meRes.user ? meRes.user : null);
          setIsAdmin(meRes.authenticated && 'is_admin' in meRes && meRes.is_admin === true);
        }
        if (mergedHosts) setHosts(mergedHosts);
      } finally {
        if (checkOnline) manualRefresh.current = false;
        if (generation !== refreshGeneration.current) return;
        setLoadingInitial(false);
        setRefreshing(false);
      }
    },
    [hubOrigin],
  );

  const [initialPairCode, setInitialPairCode] = useState<string | null>(() =>
    extractPairOfferFromLocation() ? window.location.origin + '/' + window.location.hash : null,
  );
  useEffect(() => {
    const read = () => {
      if (extractPairOfferFromLocation()) {
        setInitialPairCode(window.location.origin + '/' + window.location.hash);
        clearPairOfferFromLocation();
      }
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const handlePair = async (
    offer: import('@tako/remote/hubStore').ParsedQRPairOffer,
    signal: AbortSignal,
  ) => {
    const result = await hubApi.redeemQRInvite(
      hubOrigin,
      offer.inviteToken,
      detectDefaultDeviceLabel(),
      { hostId: offer.hostId, pubKey: offer.pubKey },
      signal,
    );
    signal.throwIfAborted();
    setJustPairedHostId(result.host.id);
    setHosts((previous) => [result.host, ...previous.filter((host) => host.id !== result.host.id)]);
    void refreshPortalData(true);
    return result.host;
  };

  // Initial load + 8-second live status refresh
  useEffect(() => {
    void refreshPortalData(false);
    let lastWake = 0;
    const wake = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastWake < 1000) return;
      lastWake = Date.now();
      void refreshPortalData(true);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshPortalData(true);
      }
    }, 8000);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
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
    if (newPassInput && newPassInput !== confirmPassInput) {
      setCredMsg({ tone: 'err', text: 'New passwords do not match.' });
      return;
    }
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
      setConfirmPassInput('');
      setCredMsg({ tone: 'ok', text: 'Account credentials updated.' });
    } catch (err) {
      setCredMsg({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to update credentials',
      });
    } finally {
      setCredBusy(false);
    }
  };

  const handleConnectHost = async (host: HubHostInfo) => {
    if (!host.online) return;
    setPortalBanner(null);
    const current = p2pSession.getState();
    if (current.host?.id === host.id && (current.phase === 'connected' || current.phase === 'reconnecting')) {
      window.dispatchEvent(new Event('tako:show-workspace'));
      return;
    }
    try {
      await p2pSession.connect(hubOrigin, host);
    } catch (err) {
      setPortalBanner({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Connection failed',
      });
    }
  };

  useEffect(() => {
    const receive = () => {
      const holder = window as Window & { takoNotificationTarget?: {hostId?: string; terminalId?: string} };
      const value = holder.takoNotificationTarget;
      if (typeof value?.hostId === 'string' && typeof value.terminalId === 'string' && value.hostId && value.terminalId) {
        delete holder.takoNotificationTarget;
        setNotificationTarget({ hostId: value.hostId, terminalId: value.terminalId });
      }
    };
    window.addEventListener('tako:notification-open', receive);
    receive();
    return () => window.removeEventListener('tako:notification-open', receive);
  }, []);
  useEffect(() => {
    if (!notificationTarget || loadingInitial) return;
    const host = hosts.find((item) => item.id === notificationTarget.hostId);
    if (!host || !host.online) {
      setPortalBanner({ tone: 'err', text: host ? `${host.name} is offline. Connect it and try again.` : 'This computer is no longer available.' });
    } else {
      window.dispatchEvent(new CustomEvent('tako:open-workspace', { detail: { ...notificationTarget, fromNotification: true } }));
      const current = p2pSession.getState();
      if (current.host?.id !== host.id || current.phase !== 'connected') void handleConnectHost(host);
    }
    setNotificationTarget(null);
  }, [notificationTarget, hosts, loadingInitial]);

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
        if (host.access_via?.includes('account') && user)
          await hubApi.renameHost(hubOrigin, host.id, hostName.trim());
        else
          localStorage.setItem(
            'tako_hub_host_alias:' + normalizeOrigin(hubOrigin) + ':' + host.id,
            hostName.trim(),
          );
      } else {
        if (host.access_via?.includes('account') && user)
          await hubApi.deleteHost(hubOrigin, host.id);
        removeQRCredential(hubOrigin, host.id);
        catalog.disconnectHost(host.id);
        localStorage.removeItem(
          'tako_hub_host_alias:' + normalizeOrigin(hubOrigin) + ':' + host.id,
        );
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

  return (
    <div className="hub-portal">
      <HubPortalLayout
        user={user}
        isAdmin={isAdmin}
        hubOrigin={hubOrigin}
        hosts={sortedHosts}
        config={hubConfig}
        loading={loadingInitial}
        refreshing={refreshing}
        connectingHostId={isConnectingP2P ? p2pState.host?.id : undefined}
        justPairedHostId={justPairedHostId}
        banner={portalBanner}
        onDismissBanner={() => setPortalBanner(null)}
        onRefresh={() => void refreshPortalData(false, true)}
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
          setCurrPassInput('');
          setNewPassInput('');
          setConfirmPassInput('');
          setCredMsg(null);
          setCredModalOpen(true);
        }}
        onRelay={() => setRelaySettingsOpen(true)}
        onPair={handlePair}
        onDisconnect={(host) => catalog.disconnectHost(host.id)}
        onDiagnostics={(host) => ({
          state: catalog.computers[host.id]?.state || 'offline',
          error: catalog.computers[host.id]?.error,
          updatedAt: catalog.computers[host.id]?.updatedAt,
          connectionPhase: catalog.computers[host.id]?.connectionPhase,
          routeMode: catalog.computers[host.id]?.routeMode,
        })}
        agentsBadge={Object.values(catalog.computers).reduce(
          (count, pc) =>
            count +
            (pc.terminals || []).filter((agent) => agent.activity_state === 'permission').length,
          0,
        )}
        feedActivity={
          <>
            {Object.values(catalog.computers).some((pc) =>
              (pc.terminals || []).some(
                (agent) =>
                  agent.activity_state === 'permission' || agent.activity_state === 'working',
              ),
            ) && (
              <>
                <div className="hub-section-heading">
                  <h2>Active agents</h2>
                </div>
                <div className="hub-setting-group">
                  {Object.values(catalog.computers).flatMap((pc) =>
                    (pc.terminals || [])
                      .filter(
                        (agent) =>
                          agent.activity_state === 'permission' ||
                          agent.activity_state === 'working',
                      )
                      .map((agent) => (
                        <button
                          type="button"
                          key={pc.host.id + agent.id}
                          className="hub-setting-row"
                          disabled={!pc.host.online}
                          onClick={() => {
                            window.dispatchEvent(
                              new CustomEvent('tako:open-workspace', {
                                detail: {
                                  hostId: pc.host.id,
                                  terminalId: agent.id,
                                  projectId: agent.project_id,
                                  cwd: agent.cwd,
                                },
                              }),
                            );
                            void handleConnectHost(pc.host);
                          }}
                        >
                          <span className={`hub-agent-state is-${agent.activity_state}`}>
                            {agent.activity_state === 'working' ? (
                              <Loader2 size={15} className="animate-spin" />
                            ) : (
                              <KeyRound size={15} />
                            )}
                          </span>
                          <span>
                            <strong>{agent.title}</strong>
                            <small>
                              {pc.host.name} ·{' '}
                              {agent.activity_state === 'permission' ? 'Needs you' : 'Working'}
                            </small>
                          </span>
                        </button>
                      )),
                  )}
                </div>
              </>
            )}
          </>
        }
        initialPairCode={initialPairCode}
        onPairCodeConsumed={() => setInitialPairCode(null)}
        renderCatalog={(tab, active) => (
          <HubCatalog
            tab={tab}
            active={active}
            hosts={sortedHosts}
            data={catalog}
            onOpen={(host, target) => {
              if (target)
                window.dispatchEvent(
                  new CustomEvent('tako:open-workspace', {
                    detail: { hostId: host.id, ...target },
                  }),
                );
              void handleConnectHost(host);
            }}
          />
        )}
      >
        {/* Device Link Approval Card (?link=ABCD-1234) */}
        {pendingLinkCode && user && (
          <div className="hub-link-card">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="hub-link-icon">
                  <Computer className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Approve Computer Link Request
                  </h2>
                  <p className="text-xs text-[#a3a3a3]">
                    Code{' '}
                    <span className="font-mono text-[#e5e5e5] font-semibold">
                      {pendingLinkCode}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={clearLinkParam}
                className="hub-icon-button"
                aria-label="Dismiss computer link request"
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
                  <label htmlFor="hub-link-display-name" className="text-[11px] text-[#a3a3a3]">Display Name on Hub</label>
                  <input
                    id="hub-link-display-name"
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
                    className="hub-button hub-primary"
                  >
                    {linkBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Approve & Link PC
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {isConnectingP2P && p2pState.host && (
          <section className="hub-connect-screen" aria-label="Connecting to computer">
            <div className="hub-pair-state" role="status">
              <Loader2 size={30} className="animate-spin" />
              <p>Connecting...</p>
              <small>{p2pState.host.name}</small>
              <button type="button" className="hub-button" onClick={() => p2pSession.disconnect()}>Cancel</button>
            </div>
          </section>
        )}
      </HubPortalLayout>

      <HubOverlayPresence>{hostEdit && (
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
      )}</HubOverlayPresence>

      <HubOverlayPresence>{loginModalOpen && (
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
                <CodeXml size={16} />
                Continue with GitHub
              </a>
            </div>
          )}
          <p className="hub-form-notice">
            Your QR-paired computers stay available when you sign in.
          </p>
        </HubPortalDialog>
      )}</HubOverlayPresence>

      <HubOverlayPresence>{credModalOpen && user && (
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
              <button type="submit" className="hub-button hub-primary" disabled={credBusy || !newUserInput.trim()}>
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
          {user.auth_provider !== 'github' && (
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
            required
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
          {newPassInput && (
            <HubField
              label="Confirm new password"
              type="password"
              autoComplete="new-password"
              required
              value={confirmPassInput}
              onChange={(event) => setConfirmPassInput(event.target.value)}
            />
          )}
        </HubPortalDialog>
      )}</HubOverlayPresence>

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
    </div>
  );
};
