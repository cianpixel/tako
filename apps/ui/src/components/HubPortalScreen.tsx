import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Computer,
  ExternalLink,
  Github,
  Globe,
  KeyRound,
  Laptop,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Monitor,
  Pencil,
  QrCode,
  Radio,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  Smartphone,
  Terminal as TerminalIcon,
  Trash2,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { TakoLogo } from './TakoLogo';
import { showConfirm, showPrompt } from './AppDialog';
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

function formatRelativeSeen(tsMs: number): string {
  if (!tsMs) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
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
    if (!params.has('link') && !window.location.hash.includes('pair=')) p2pSession.restoreSavedHost();
  }, []);
  const [hubConfig, setHubConfig] = useState<HubPublicConfig | null>(null);
  const [user, setUser] = useState<HubUser | null>(null);
  const [hosts, setHosts] = useState<HubHostInfo[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [portalBanner, setPortalBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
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
  const [turnUrlInput, setTurnUrlInput] = useState(() => loadClientCustomICEServers()[0]?.urls?.[0] || '');
  const [turnUserInput, setTurnUserInput] = useState(() => loadClientCustomICEServers()[0]?.username || '');
  const [turnPassInput, setTurnPassInput] = useState(() => loadClientCustomICEServers()[0]?.credential || '');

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
        );
        if (cancelled) return;
        setJustPairedHostId(res.host.id);
        setPortalBanner({
          tone: 'ok',
          text: `Paired with "${res.host.name}"! Tap the computer below to open Direct P2P.`,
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
    window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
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
        urls: u.split(',').map((s) => s.trim()).filter(Boolean),
        ...(turnUserInput.trim() ? { username: turnUserInput.trim() } : {}),
        ...(turnPassInput ? { credential: turnPassInput } : {}),
      };
      saveClientCustomICEServers([entry]);
    }
    setTurnModalOpen(false);
    setPortalBanner({
      tone: 'ok',
      text: u ? 'Saved custom TURN/STUN server for this browser.' : 'Cleared custom TURN server (100% Direct P2P mode).',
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
        text: err instanceof Error ? err.message : 'Direct P2P connection failed',
      });
    }
  };

  const handleRenameHost = async (host: HubHostInfo, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = await showPrompt({
      title: 'Rename Computer',
      description: 'Enter a display name for this computer on Tako Hub:',
      defaultValue: host.name,
      confirmLabel: 'Save',
    });
    if (!next || !next.trim() || next.trim() === host.name) return;
    try {
      await hubApi.renameHost(hubOrigin, host.id, next.trim());
      await refreshPortalData(true);
    } catch (err) {
      setPortalBanner({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Rename failed (sign into Hub account to rename)',
      });
    }
  };

  const handleRemoveHost = async (host: HubHostInfo, e: React.MouseEvent) => {
    e.stopPropagation();
    const viaAccount = host.access_via?.includes('account') && Boolean(user);
    const ok = await showConfirm({
      title: viaAccount ? `Unlink "${host.name}" from Hub?` : `Remove "${host.name}" from this device?`,
      description: viaAccount
        ? 'This removes the computer from your Hub account and revokes all QR pairings for it.'
        : 'This removes the saved QR pairing credential from this browser.',
      confirmLabel: viaAccount ? 'Unlink Computer' : 'Remove',
      danger: true,
    });
    if (!ok) return;
    removeQRCredential(hubOrigin, host.id);
    if (viaAccount) {
      try {
        await hubApi.deleteHost(hubOrigin, host.id);
      } catch (err) {
        setPortalBanner({
          tone: 'err',
          text: err instanceof Error ? err.message : 'Failed to delete computer',
        });
      }
    }
    await refreshPortalData(true);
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
    p2pState.phase === 'syncing-ui';
  const hasCustomTurn = loadClientCustomICEServers().length > 0;

  return (
    <div className="min-h-full w-full bg-[#0a0a0a] text-[#f0f0f0] flex flex-col select-none">
      {/* Top Bar */}
      <header className="border-b border-white/[0.07] bg-[#121212]/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <TakoLogo className="w-6 h-6 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm tracking-tight text-white">Tako Hub</span>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                  Direct P2P
                </span>
              </div>
              <div className="text-[11px] text-[#8a8a8a] truncate hidden sm:block">
                Zero-relay WebRTC signaling directory · End-to-end DTLS 1.3
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTurnModalOpen(true)}
              title="NAT / Optional TURN Settings"
              className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer transition-colors ${
                hasCustomTurn
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : 'border-white/[0.09] bg-[#1a1a1a] hover:bg-[#222] text-[#cfcfcf]'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{hasCustomTurn ? 'TURN Configured' : 'NAT / ICE'}</span>
            </button>

            {user ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setNewUserInput(user.username);
                    setCredMsg(null);
                    setCredModalOpen(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-white/[0.09] bg-[#1a1a1a] hover:bg-[#222] text-xs text-[#e5e5e5] flex items-center gap-1.5 cursor-pointer"
                  title="Manage Hub Account"
                >
                  <UserCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="max-w-[110px] truncate">{user.username}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  title="Sign out of Hub account (keeps QR-paired computers)"
                  className="p-1.5 rounded-lg border border-white/[0.09] bg-[#1a1a1a] hover:bg-[#222] text-[#a3a3a3] hover:text-white cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthError(null);
                  setLoginModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] font-medium text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
        {portalBanner && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex items-start justify-between gap-3 ${
              portalBanner.tone === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-red-500/30 bg-red-500/10 text-red-200'
            }`}
          >
            <span className="leading-relaxed">{portalBanner.text}</span>
            <button
              type="button"
              onClick={() => setPortalBanner(null)}
              className="text-current/70 hover:text-current cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Device Link Approval Card (?link=ABCD-1234) */}
        {pendingLinkCode && user && (
          <div className="rounded-2xl border border-emerald-500/35 bg-[#141414] p-5 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300">
                  <Computer className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">Approve Computer Link Request</h2>
                  <p className="text-xs text-[#a3a3a3]">
                    Code <span className="font-mono text-emerald-300 font-semibold">{pendingLinkCode}</span>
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
          <div className="rounded-2xl border border-white/[0.12] bg-[#141414] p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Loader2 className="w-5 h-5 text-emerald-400 animate-spin shrink-0" />
                <div>
                  <div className="text-sm font-medium text-white">
                    Connecting directly to {p2pState.host.name}...
                  </div>
                  <div className="text-xs text-[#9e9e9e]">
                    {p2pState.phase === 'signaling'
                      ? 'Step 1/3 · Exchanging signed SDP offer over Hub WebSocket...'
                      : p2pState.phase === 'punching'
                        ? 'Step 2/3 · Punching NAT (UDP STUN) & opening encrypted DTLS 1.3 DataChannel...'
                        : 'Step 3/3 · Loading matching UI bundle directly from your PC over P2P...'}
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

        {/* Section Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-base font-semibold text-white flex items-center gap-2">
              My Computers
              {hosts.length > 0 && (
                <span className="text-xs font-normal text-[#8a8a8a]">({hosts.length})</span>
              )}
            </h1>
            <p className="text-xs text-[#8a8a8a] mt-0.5">
              Select an online computer to establish a direct peer-to-peer tunnel. Hub WebSocket closes once connected.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshPortalData(false)}
            disabled={refreshing}
            className="px-2.5 py-1.5 rounded-lg border border-white/[0.08] bg-[#151515] hover:bg-[#1e1e1e] text-xs text-[#cfcfcf] flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>

        {/* Computer List */}
        {loadingInitial ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-[#8a8a8a]">
            <Loader2 className="w-6 h-6 animate-spin" />
            <span className="text-xs">Loading paired computers...</span>
          </div>
        ) : sortedHosts.length === 0 ? (
          <div className="rounded-2xl border border-white/[0.08] bg-[#131313] p-7 sm:p-9 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-white/[0.05] border border-white/[0.08] flex items-center justify-center mx-auto text-[#cfcfcf]">
              <QrCode className="w-6 h-6" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h2 className="text-sm font-semibold text-white">No Computers Paired Yet</h2>
              <p className="text-xs text-[#9a9a9a] leading-relaxed">
                On your computer, open <strong>Tako → Settings → Remote → Tako Hub</strong> to link your PC, then scan{' '}
                <strong>Show P2P QR Code</strong> with your phone camera (no phone login required) — or sign in with your Hub account above.
              </p>
            </div>
            {!user && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setLoginModalOpen(true)}
                  className="px-4 py-2 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] font-medium text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign in with Hub Account
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {sortedHosts.map((host) => {
              const isJustPaired = host.id === justPairedHostId;
              const isConnectingThis = isConnectingP2P && p2pState.host?.id === host.id;
              return (
                <div
                  key={host.id}
                  onClick={() => void handleConnectHost(host)}
                  className={`group rounded-2xl border p-4 transition-all flex flex-col justify-between gap-4 ${
                    host.online
                      ? 'border-white/[0.1] bg-[#141414] hover:border-white/[0.24] hover:bg-[#191919] cursor-pointer'
                      : 'border-white/[0.05] bg-[#111111] opacity-65'
                  } ${isJustPaired ? 'ring-1 ring-emerald-500/50' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                          host.online
                            ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                            : 'bg-white/[0.04] border-white/[0.07] text-[#737373]'
                        }`}
                      >
                        {host.os === 'darwin' ? (
                          <Laptop className="w-5 h-5" />
                        ) : (
                          <Monitor className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-white truncate">{host.name}</span>
                          {isJustPaired && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/20 text-emerald-300">
                              New
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#8a8a8a] flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span>
                            {host.os}/{host.arch}
                          </span>
                          {host.hostname && host.hostname !== host.name && (
                            <>
                              <span>·</span>
                              <span className="truncate max-w-[130px]">{host.hostname}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {user && host.access_via?.includes('account') && (
                        <button
                          type="button"
                          onClick={(e) => void handleRenameHost(host, e)}
                          title="Rename computer"
                          className="p-1.5 rounded-lg text-[#8a8a8a] hover:text-white hover:bg-white/[0.07] cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => void handleRemoveHost(host, e)}
                        title="Remove computer"
                        className="p-1.5 rounded-lg text-[#8a8a8a] hover:text-red-400 hover:bg-white/[0.07] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                    <div className="flex items-center gap-2 flex-wrap">
                      {host.online ? (
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                          Online
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-[#7a7a7a]">
                          <WifiOff className="w-3 h-3" />
                          Offline · {formatRelativeSeen(host.last_seen_at)}
                        </span>
                      )}

                      {host.online && host.active_terminals > 0 && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] text-[#cfcfcf]">
                          <TerminalIcon className="w-2.5 h-2.5" />
                          {host.active_terminals} active
                        </span>
                      )}

                      {host.access_via?.includes('qr') && (
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.07] text-[10px] text-[#a3a3a3]">
                          QR Paired
                        </span>
                      )}
                      {host.access_via?.includes('account') && (
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.05] border border-white/[0.07] text-[10px] text-[#a3a3a3]">
                          Account
                        </span>
                      )}
                    </div>

                    {host.online && (
                      <span className="text-xs font-medium text-white group-hover:translate-x-0.5 transition-transform inline-flex items-center gap-1 shrink-0">
                        {isConnectingThis ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Connecting
                          </>
                        ) : (
                          <>
                            Open P2P <ExternalLink className="w-3 h-3 opacity-75" />
                          </>
                        )}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Architecture Footer Note */}
        <div className="pt-4 border-t border-white/[0.05] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#6e6e6e]">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400/80 shrink-0" />
            <span>
              Terminal I/O, files, git diffs & media stream 100% peer-to-peer over WebRTC DataChannels (never through Hub).
            </span>
          </div>
          {hubConfig?.version && <span className="font-mono">Hub v{hubConfig.version}</span>}
        </div>
      </main>

      {/* Hub Account Sign-In Modal */}
      {loginModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl border border-white/[0.12] bg-[#141414] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  {pendingLinkCode ? 'Sign In to Approve Computer' : 'Sign In to Tako Hub'}
                </h2>
                <p className="text-[11px] text-[#9a9a9a] mt-0.5">
                  Public sign-up is locked. Use your Hub admin credentials.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLoginModalOpen(false)}
                className="p-1 text-[#8a8a8a] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {authError && (
              <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/25 text-xs text-red-300">
                {authError}
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-3">
              <div className="space-y-1">
                <label className="text-[11px] text-[#a3a3a3]">Username</label>
                <input
                  type="text"
                  autoFocus
                  autoComplete="username"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder="admin"
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#a3a3a3]">Password</label>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                />
              </div>
              <button
                type="submit"
                disabled={authBusy || !usernameInput.trim() || !passwordInput}
                className="w-full py-2 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-45 text-[#141414] font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {authBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                Sign In
              </button>
            </form>

            {hubConfig?.github_enabled && (
              <>
                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-white/[0.08]" />
                  <span className="px-2 text-[10px] uppercase text-[#737373]">or</span>
                  <div className="flex-grow border-t border-white/[0.08]" />
                </div>
                <a
                  href={`${hubOrigin}/api/hub/v1/auth/github/start?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`}
                  className="w-full py-2 rounded-lg border border-white/[0.12] bg-[#1c1c1c] hover:bg-[#242424] text-white font-medium text-xs flex items-center justify-center gap-2"
                >
                  <Github className="w-4 h-4" />
                  Continue with GitHub
                </a>
              </>
            )}

            <p className="text-[11px] text-[#787878] leading-relaxed">
              Tip: Existing QR-paired computers on this device are automatically merged without duplicates when you sign in.
            </p>
          </div>
        </div>
      )}

      {/* Change Username / Password Modal */}
      {credModalOpen && user && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl border border-white/[0.12] bg-[#141414] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Hub Account Security</h2>
                <p className="text-[11px] text-[#9a9a9a] mt-0.5">
                  Update your Hub admin username or password.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCredModalOpen(false)}
                className="p-1 text-[#8a8a8a] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {credMsg && (
              <div
                className={`p-2.5 rounded-lg border text-xs ${
                  credMsg.tone === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/25 text-red-300'
                }`}
              >
                {credMsg.text}
              </div>
            )}

            <form onSubmit={handleUpdateCredentials} className="space-y-3">
              {user.auth_provider === 'password' && (
                <div className="space-y-1">
                  <label className="text-[11px] text-[#a3a3a3]">Current Password</label>
                  <input
                    type="password"
                    value={currPassInput}
                    onChange={(e) => setCurrPassInput(e.target.value)}
                    className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                  />
                </div>
              )}
              <div className="space-y-1">
                <label className="text-[11px] text-[#a3a3a3]">New Username</label>
                <input
                  type="text"
                  value={newUserInput}
                  onChange={(e) => setNewUserInput(e.target.value)}
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-[#a3a3a3]">New Password (min 8 chars, optional)</label>
                <input
                  type="password"
                  value={newPassInput}
                  onChange={(e) => setNewPassInput(e.target.value)}
                  placeholder="Leave blank to keep current password"
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-3 py-2 text-xs text-white outline-none focus:border-white/30"
                />
              </div>
              <button
                type="submit"
                disabled={credBusy}
                className="w-full py-2 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-45 text-[#141414] font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {credBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                Save Changes
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Optional Client TURN Fallback Modal */}
      {turnModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl border border-white/[0.12] bg-[#141414] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">NAT Traversal / Optional TURN</h2>
                <p className="text-[11px] text-[#9a9a9a] mt-0.5 leading-relaxed">
                  By default Tako uses public STUN for 100% direct UDP P2P. If a strict corporate firewall or symmetric 4G CGNAT blocks UDP, you can optionally add your own TURN server.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTurnModalOpen(false)}
                className="p-1 text-[#8a8a8a] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveClientTurn} className="space-y-3">
              <div className="space-y-1">
                <label className="text-[11px] text-[#a3a3a3]">TURN / STUN URL (leave empty for pure P2P)</label>
                <input
                  type="text"
                  value={turnUrlInput}
                  onChange={(e) => setTurnUrlInput(e.target.value)}
                  placeholder="turn:turn.yourdomain.com:3478"
                  className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-3 py-2 text-xs font-mono text-white outline-none focus:border-white/30"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] text-[#a3a3a3]">Username</label>
                  <input
                    type="text"
                    value={turnUserInput}
                    onChange={(e) => setTurnUserInput(e.target.value)}
                    className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-2.5 py-1.5 text-xs text-white outline-none focus:border-white/30"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-[#a3a3a3]">Credential</label>
                  <input
                    type="password"
                    value={turnPassInput}
                    onChange={(e) => setTurnPassInput(e.target.value)}
                    className="w-full rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-2.5 py-1.5 text-xs text-white outline-none focus:border-white/30"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full py-2 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Save ICE Configuration
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
