import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { api, type HubQRInviteResponse } from '../api/client';
import { showConfirm } from './AppDialog';
import { useTranslation } from '../i18n';
import { loadSettings, saveSettings } from '../utils/settings';
import { p2pSession } from '../p2p/p2pSession';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  QrCode,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unplug,
  Wifi,
} from 'lucide-react';

export const RemotePanel: React.FC = () => {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const isRemoteP2PViewer = p2pSession.isActive();

  const { data } = useQuery({ queryKey: ['remote-devices'], queryFn: api.listRemoteDevices });
  const { data: netInfo, refetch: refetchNet } = useQuery({
    queryKey: ['remote-network'],
    queryFn: api.getRemoteNetwork,
  });

  const { data: hubStatus, refetch: refetchHub } = useQuery({
    queryKey: ['remote-hub-status'],
    queryFn: api.getHubStatus,
    refetchInterval: (q) => (q.state.data?.pending_user_code ? 2200 : 10000),
  });

  const { data: hubDevicesData, refetch: refetchHubDevices } = useQuery({
    queryKey: ['remote-hub-devices'],
    queryFn: api.listHubDevices,
    enabled: Boolean(hubStatus?.linked),
  });

  const [hubUrlInput, setHubUrlInput] = useState<string>('');
  const [hubBusy, setHubBusy] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [qrInvite, setQrInvite] = useState<HubQRInviteResponse | null>(null);
  const [qrSvg, setQrSvg] = useState<string>('');
  const [showTurnConfig, setShowTurnConfig] = useState(false);
  const [turnUrl, setTurnUrl] = useState('');
  const [turnUsername, setTurnUsername] = useState('');
  const [turnCredential, setTurnCredential] = useState('');
  const [turnSavedToast, setTurnSavedToast] = useState(false);

  const [pairCode, setPairCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lanEnabled, setLanEnabled] = useState<boolean>(() => loadSettings().allowLanAccess);
  const [autoRestoreMs, setAutoRestoreMs] = useState<number | null>(
    () => loadSettings().mobileAutoRestoreFitMs ?? null,
  );
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (hubStatus?.hub_url && !hubUrlInput) {
      setHubUrlInput(hubStatus.hub_url);
    }
    if (hubStatus?.custom_ice_servers) {
      const first = hubStatus.custom_ice_servers[0];
      setTurnUrl(first?.urls?.[0] || '');
      setTurnUsername(first?.username || '');
      setTurnCredential(first?.credential || '');
    }
  }, [hubStatus?.hub_url, hubStatus?.custom_ice_servers]);

  useEffect(() => {
    const onSettingsUpdated = () => {
      const s = loadSettings();
      setLanEnabled(s.allowLanAccess);
      setAutoRestoreMs(s.mobileAutoRestoreFitMs ?? null);
      void refetchNet();
    };
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => window.removeEventListener('tako:settings-updated', onSettingsUpdated);
  }, [refetchNet]);

  const effectiveLanEnabled = netInfo ? netInfo.lan_enabled : lanEnabled;
  const listeningOnLan = Boolean(netInfo?.listening_on_lan);

  const handleToggleLan = async () => {
    const next = !effectiveLanEnabled;
    setLanEnabled(next);
    saveSettings({ allowLanAccess: next });
    setTimeout(() => void refetchNet(), 350);
  };

  const copyWithFeedback = (value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedUrl(value);
    window.setTimeout(() => setCopiedUrl((prev) => (prev === value ? null : prev)), 1500);
  };

  const handleConnectHub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hubUrlInput.trim()) return;
    setHubBusy(true);
    setHubError(null);
    try {
      const res = await api.connectHub(hubUrlInput.trim());
      await refetchHub();
      window.open(res.verify_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Failed to start Hub link');
    } finally {
      setHubBusy(false);
    }
  };

  const handleDisconnectHub = async () => {
    const ok = await showConfirm({
      title: 'Disconnect this PC from Tako Hub?',
      description: 'This PC will stop appearing online on Tako Hub until linked again.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    setHubBusy(true);
    setHubError(null);
    try {
      await api.disconnectHub();
      setQrInvite(null);
      setQrSvg('');
      await refetchHub();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setHubBusy(false);
    }
  };

  const handleCreateQRInvite = async () => {
    setHubBusy(true);
    setHubError(null);
    try {
      const inv = await api.createHubQRInvite();
      const svg = await QRCode.toString(inv.qr_url, {
        type: 'svg',
        margin: 1,
        width: 196,
        color: { dark: '#f5f5f5', light: '#141414' },
      });
      setQrInvite(inv);
      setQrSvg(svg);
      void refetchHubDevices();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Failed to generate QR code');
    } finally {
      setHubBusy(false);
    }
  };

  const handleSaveHostTurn = async (e: React.FormEvent) => {
    e.preventDefault();
    setHubBusy(true);
    setHubError(null);
    try {
      const u = turnUrl.trim();
      await api.updateHubICE(
        u
          ? [
              {
                urls: u.split(',').map((s) => s.trim()).filter(Boolean),
                ...(turnUsername.trim() ? { username: turnUsername.trim() } : {}),
                ...(turnCredential ? { credential: turnCredential } : {}),
              },
            ]
          : [],
      );
      setTurnSavedToast(true);
      setTimeout(() => setTurnSavedToast(false), 1800);
      await refetchHub();
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Failed to save ICE servers');
    } finally {
      setHubBusy(false);
    }
  };

  const handleRevokeHubDevice = async (id: string, name: string) => {
    const ok = await showConfirm({
      title: `Revoke QR device "${name}"?`,
      description: 'This phone will no longer be able to connect to this PC via its QR pairing token.',
      confirmLabel: 'Revoke Device',
      danger: true,
    });
    if (!ok) return;
    await api.revokeHubDevice(id);
    await refetchHubDevices();
  };

  const handleStartPair = async () => {
    setBusy(true);
    try {
      const res = await api.startPairing();
      setPairCode(res.pair_code);
      setExpiresAt(res.expires_at);
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (id: string, name: string) => {
    const ok = await showConfirm({
      title: t('remote.revokeConfirmTitle', 'Revoke device "{{name}}"?', { name }),
      description: t(
        'remote.revokeConfirmDesc',
        'This device will be signed out and disconnected from terminal control immediately.',
      ),
      confirmLabel: t('remote.revokeConfirmBtn', 'Revoke Access'),
      danger: true,
    });
    if (!ok) return;
    await api.revokeRemoteDevice(id);
    qc.invalidateQueries({ queryKey: ['remote-devices'] });
  };

  const daemonPort = netInfo?.port || '47821';
  const tailscaleCmd = `tailscale serve --bg http://127.0.0.1:${daemonPort}`;
  const tailscaleUrls = netInfo?.tailscale_urls ?? [];
  const listeningOnTailscale = Boolean(netInfo?.listening_on_tailscale && tailscaleUrls.length > 0);

  return (
    <div className="p-3 space-y-4 overflow-y-auto h-full text-xs bg-[#171717] text-[#f0f0f0]">
      {/* Tako Hub (Anywhere Direct WebRTC P2P) */}
      <div className="p-3 rounded-lg border border-white/[0.09] bg-[#141414] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5 text-emerald-400" />
            <span>Tako Hub - Automatic connection</span>
            {hubStatus?.linked && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                  hubStatus.connected
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25'
                    : 'bg-amber-500/15 text-amber-300 border-amber-500/25'
                }`}
              >
                {hubStatus.connected ? 'Online' : 'Reconnecting'}
              </span>
            )}
          </div>
          {hubStatus && hubStatus.active_p2p_peers > 0 && (
            <span className="text-[10px] font-medium text-emerald-300">
              {hubStatus.active_p2p_peers} P2P {hubStatus.active_p2p_peers === 1 ? 'peer' : 'peers'}
            </span>
          )}
        </div>

        <p className="text-[11px] text-[#acacac] leading-relaxed">
          Connect from anywhere without entering an IP address. Tako chooses an available direct
          connection and falls back to encrypted Hub relay when needed.
        </p>

        {hubError && (
          <div className="p-2 rounded-md bg-red-500/10 border border-red-500/25 text-[11px] text-red-300">
            {hubError}
          </div>
        )}

        {hubStatus?.last_error && !hubStatus.connected && (
          <div className="p-2 rounded-md bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200">
            {hubStatus.last_error}
          </div>
        )}

        {isRemoteP2PViewer ? (
          <div className="p-2.5 rounded-lg bg-[#1c1c1c] border border-white/[0.07] text-[11px] text-[#bdbdbd]">
            Connected to this computer over WebRTC P2P ({hubStatus?.hub_url || 'Tako Hub'}). Host link settings can only be changed from the local desktop.
          </div>
        ) : !hubStatus?.linked ? (
          <div className="space-y-2.5">
            <form onSubmit={handleConnectHub} className="flex flex-col sm:flex-row gap-1.5">
              <input
                type="text"
                value={hubUrlInput}
                onChange={(e) => setHubUrlInput(e.target.value)}
                placeholder="https://tako.yourdomain.com"
                className="flex-1 rounded-lg border border-white/[0.1] bg-[#1c1c1c] px-2.5 py-1.5 text-xs text-white outline-none focus:border-white/25 font-mono"
              />
              <button
                type="submit"
                disabled={hubBusy || !hubUrlInput.trim()}
                className="px-3 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#141414] font-medium flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                {hubBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                Connect PC
              </button>
            </form>

            {hubStatus?.pending_user_code && (
              <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.07] space-y-2 text-center">
                <div className="text-[10px] uppercase tracking-wider text-emerald-300">
                  Waiting for Hub Approval
                </div>
                <div className="text-xl font-mono font-bold tracking-[0.2em] text-white">
                  {hubStatus.pending_user_code}
                </div>
                {hubStatus.pending_verify_url && (
                  <div className="flex items-center justify-center gap-2">
                    <a
                      href={hubStatus.pending_verify_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/15 text-[11px] text-white inline-flex items-center gap-1"
                    >
                      Open Approval Page <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      type="button"
                      onClick={() => copyWithFeedback(hubStatus.pending_verify_url!)}
                      className="px-2 py-1 rounded-md bg-white/10 hover:bg-white/15 text-[11px] text-[#d4d4d4] cursor-pointer inline-flex items-center gap-1"
                    >
                      {copiedUrl === hubStatus.pending_verify_url ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      Copy Link
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 bg-[#1c1c1c] border border-white/[0.07] rounded-lg px-2.5 py-1.5">
              <div className="min-w-0">
                <div className="font-mono text-[11px] text-[#e5e5e5] truncate">{hubStatus.hub_url}</div>
                {hubStatus.owner_username && (
                  <div className="text-[10px] text-[#8a8a8a]">Account: {hubStatus.owner_username}</div>
                )}
              </div>
              <button
                type="button"
                onClick={handleDisconnectHub}
                disabled={hubBusy}
                title="Disconnect PC from Hub"
                className="px-2 py-1 rounded-md text-[11px] text-[#acacac] hover:text-red-300 hover:bg-white/[0.06] flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Unplug className="w-3 h-3" />
                Unlink
              </button>
            </div>

            <p className="text-[11px] leading-relaxed text-[#a3a3a3]">Pair once. Tako automatically tries LAN, Tailscale and WebRTC, with encrypted Hub relay as fallback. No IP address or separate pairing is needed.</p>
            <button
              type="button"
              onClick={handleCreateQRInvite}
              disabled={hubBusy || !hubStatus.connected}
              className="w-full py-2 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#141414] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {hubBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <QrCode className="w-3.5 h-3.5" />}
              Pair phone - one QR for every connection
            </button>

            {qrInvite && qrSvg && (
              <div className="p-3 rounded-lg border border-white/[0.12] bg-[#1a1a1a] flex flex-col items-center space-y-2">
                <div
                  className="rounded-lg overflow-hidden border border-white/[0.08] bg-[#141414] p-2"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
                <div className="text-[11px] text-[#cfcfcf] text-center">
                  Scan with your phone camera to add <strong>{qrInvite.host_name}</strong> to Tako Hub
                </div>
                <div className="flex items-center gap-2 text-[10px] text-[#8a8a8a]">
                  <span>One-time QR · Expires in 10 minutes</span>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => copyWithFeedback(qrInvite.qr_url)}
                    className="text-[#e5e5e5] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedUrl === qrInvite.qr_url ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" /> Copy Pair URL
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {(hubDevicesData?.items?.length ?? 0) > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[11px] font-medium text-[#cfcfcf]">Hub QR-Paired Phones</div>
                {hubDevicesData!.items.map((dev) => (
                  <div
                    key={dev.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-white/[0.06] bg-[#1c1c1c]"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] text-[#f0f0f0] truncate">{dev.device_name}</div>
                      <div className="text-[10px] text-[#787878]">
                        Last active: {new Date(dev.last_seen_at).toLocaleDateString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRevokeHubDevice(dev.id, dev.device_name)}
                      title="Revoke QR device"
                      className="p-1 text-[#9a9a9a] hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {hubStatus.relay_settings && <div className="space-y-2 border-t border-white/[0.06] pt-3">
              <div className="text-xs font-medium text-[#e5e5e5]">Hub relay policy</div>
              <p className="text-[11px] leading-relaxed text-[#9a9a9a]">Managed in the Hub administrator page. Applies to new connections; this PC refreshes the policy about every 25 seconds.</p>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-[#a3a3a3]">
                <dt>Automatic relay</dt><dd className="text-right">{hubStatus.relay_settings.enabled?'Enabled':'Disabled'}</dd>
                <dt>P2P wait</dt><dd className="text-right">{hubStatus.relay_settings.p2p_timeout_ms/1000} s</dd>
                <dt>Output batching</dt><dd className="text-right">{hubStatus.relay_settings.batch_ms===0?'Off':`${hubStatus.relay_settings.batch_ms} ms`}</dd>
                <dt>Queue per endpoint</dt><dd className="text-right">{hubStatus.relay_settings.queue_limit_mib} MiB</dd>
                <dt>Send window</dt><dd className="text-right">{Math.min(hubStatus.relay_settings.max_inflight * 64, hubStatus.relay_settings.queue_limit_mib * 1024)} KiB</dd>
              </dl>
            </div>}

            {/* Collapsible Optional TURN Fallback */}
            <div className="pt-1 border-t border-white/[0.06]">
              <button
                type="button"
                onClick={() => setShowTurnConfig((v) => !v)}
                className="flex items-center gap-1 text-[11px] text-[#9a9a9a] hover:text-[#e5e5e5] cursor-pointer"
              >
                {showTurnConfig ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                <span>Optional TURN Fallback (for symmetric 4G CGNAT)</span>
              </button>
              {showTurnConfig && (
                <form onSubmit={handleSaveHostTurn} className="mt-2 space-y-2">
                  <input
                    type="text"
                    value={turnUrl}
                    onChange={(e) => setTurnUrl(e.target.value)}
                    placeholder="turn:turn.yourdomain.com:3478 (leave empty for pure STUN)"
                    className="w-full rounded-md border border-white/[0.1] bg-[#1c1c1c] px-2.5 py-1.5 text-[11px] font-mono text-white outline-none focus:border-white/25"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={turnUsername}
                      onChange={(e) => setTurnUsername(e.target.value)}
                      placeholder="TURN username"
                      className="rounded-md border border-white/[0.1] bg-[#1c1c1c] px-2.5 py-1.5 text-[11px] text-white outline-none focus:border-white/25"
                    />
                    <input
                      type="password"
                      value={turnCredential}
                      onChange={(e) => setTurnCredential(e.target.value)}
                      placeholder="TURN credential"
                      className="rounded-md border border-white/[0.1] bg-[#1c1c1c] px-2.5 py-1.5 text-[11px] text-white outline-none focus:border-white/25"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={hubBusy}
                    className="px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/15 text-[11px] text-white font-medium cursor-pointer inline-flex items-center gap-1.5"
                  >
                    {turnSavedToast ? <Check className="w-3 h-3 text-emerald-400" /> : null}
                    {turnSavedToast ? 'Saved' : 'Save ICE Settings'}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}
      </div>

      <details className="space-y-3"><summary className="cursor-pointer text-xs text-[#a3a3a3]">Advanced: standalone LAN / Tailscale pairing</summary><div className="space-y-4 pt-3">
      {/* Local LAN / Tailscale Direct Pairing */}
      <div className="space-y-2.5">
        <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
          <Smartphone className="w-3.5 h-3.5 text-[#a3a3a3]" /> {t('remote.title', 'Local LAN / Tailscale Pairing')}
        </div>
        <p className="text-[11px] text-[#acacac] leading-relaxed">
          {t(
            'remote.subtitle',
            'Your phone acts as a remote client connecting to the Go daemon on this computer. No agent processes or provider credentials are stored on the phone.',
          )}
        </p>

        <button
          onClick={handleStartPair}
          disabled={busy}
          className="w-full py-2 rounded-lg bg-white/[0.09] hover:bg-white/[0.14] disabled:opacity-40 text-[#f0f0f0] font-medium flex items-center justify-center gap-1.5 cursor-pointer border border-white/[0.08]"
        >
          <KeyRound className="w-3.5 h-3.5" /> {t('remote.generateCodeBtn', 'Generate 6-Digit Pairing Code (2 min)')}
        </button>

        {pairCode && (
          <div className="p-3 rounded-lg border border-white/[0.12] bg-[#1f1f1f] text-center space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-[#9e9e9e]">
              {t('remote.enterCodeOnPhone', 'Enter this code on your phone')}
            </div>
            <div className="text-2xl font-mono font-bold tracking-[0.25em] text-[#f0f0f0]">{pairCode}</div>
            {expiresAt && (
              <div className="text-[10px] text-[#737373]">
                {t('remote.oneTimeHint', 'One-time use · Expires in 2 minutes')}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="p-3 rounded-lg border border-white/[0.07] bg-[#141414] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-[#d4d4d4] flex items-center gap-1.5">
            <Wifi className="w-3.5 h-3.5 text-[#a3a3a3]" />{' '}
            {t('remote.lanTitle', 'LAN Wi-Fi Access')}
            {listeningOnLan && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                {t('remote.lanActiveBadge', 'Active')}
              </span>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={effectiveLanEnabled}
            onClick={handleToggleLan}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
              effectiveLanEnabled ? 'bg-emerald-500' : 'bg-white/[0.12]'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                effectiveLanEnabled ? 'translate-x-4.5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
        <p className="text-[11px] text-[#acacac] leading-relaxed">
          {t(
            'remote.lanDesc',
            'Allow phones on the same Wi-Fi network to connect directly to Tako Desktop using the 6-digit pairing code.',
          )}
        </p>
        {effectiveLanEnabled && (netInfo?.lan_urls?.length ?? 0) > 0 && (
          <div className="space-y-1">
            {netInfo!.lan_urls.map((u) => (
              <div
                key={u}
                className="flex items-center gap-1 bg-[#1c1c1c] border border-white/[0.07] rounded-lg p-1.5 font-mono text-[10px] text-[#d4d4d4]"
              >
                <span className="flex-1 truncate">{u}</span>
                <button
                  type="button"
                  onClick={() => copyWithFeedback(u)}
                  title={t('remote.copyUrlTooltip', 'Copy URL')}
                  className="p-1 text-[#acacac] hover:text-white cursor-pointer"
                >
                  {copiedUrl === u ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="p-3 rounded-lg border border-white/[0.07] bg-[#141414] space-y-2">
        <div className="font-medium text-[#d4d4d4] flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-[#a3a3a3]" />{' '}
          {t('remote.tailscaleTitle', 'Tailscale Access')}
          {listeningOnTailscale && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
              {t('remote.lanActiveBadge', 'Active')}
            </span>
          )}
        </div>
        {tailscaleUrls.length > 0 && (
          <div className="space-y-1">
            {tailscaleUrls.map((u) => (
              <div
                key={u}
                className="flex items-center gap-1 bg-[#1c1c1c] border border-white/[0.07] rounded-lg p-1.5 font-mono text-[10px] text-[#d4d4d4]"
              >
                <span className="flex-1 truncate">{u}</span>
                <button
                  type="button"
                  onClick={() => copyWithFeedback(u)}
                  title={t('remote.copyUrlTooltip', 'Copy URL')}
                  className="p-1 text-[#acacac] hover:text-white cursor-pointer"
                >
                  {copiedUrl === u ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
            ))}
          </div>
        )}
        <p className="text-[11px] text-[#acacac] leading-relaxed">
          {t(
            'remote.tailscaleDesc',
            'Use tailscale serve for valid HTTPS (enables PWA install & Clipboard API on iOS/Android) without opening router ports:',
          )}
        </p>
        <div className="flex items-center gap-1 bg-[#1c1c1c] border border-white/[0.07] rounded-lg p-1.5 font-mono text-[10px] text-[#d4d4d4]">
          <span className="flex-1 truncate">{tailscaleCmd}</span>
          <button
            type="button"
            onClick={() => copyWithFeedback(tailscaleCmd)}
            title={t('remote.copyCmdTooltip', 'Copy command')}
            className="p-1 text-[#acacac] hover:text-white cursor-pointer"
          >
            {copiedUrl === tailscaleCmd ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Mobile terminal auto-restore fit preference */}
      <div className="p-3 rounded-lg border border-white/[0.07] bg-[#1c1c1c] space-y-2">
        <div className="flex items-center gap-2 font-medium text-[#e5e5e5]">
          <Smartphone className="w-3.5 h-3.5 text-[#a3a3a3]" />
          <span>{t('remote.whenLeaveMobileTitle', 'When you leave the mobile app')}</span>
        </div>
        <p className="text-[11px] leading-relaxed text-[#a3a3a3]">
          {t(
            'remote.whenLeaveMobileDesc',
            "While you're using a terminal on your phone, Tako shrinks it to fit your phone screen. When you close the app or switch away, this controls whether it stays at phone size (so interactive CLI tools don't reflow) or resizes back to your desktop. You can always use Restore or Restore all on the banner to resize manually.",
          )}
        </p>
        <select
          value={autoRestoreMs === null ? 'indefinite' : String(autoRestoreMs)}
          onChange={(e) => {
            const v = e.target.value;
            const nextMs = v === 'indefinite' ? null : Number(v);
            setAutoRestoreMs(nextMs);
            saveSettings({ mobileAutoRestoreFitMs: nextMs });
          }}
          className="w-full sm:w-auto min-w-[220px] rounded-md border border-white/[0.1] bg-[#141414] px-2.5 py-1.5 text-xs text-[#f0f0f0] outline-none focus:border-white/25 cursor-pointer"
        >
          <option value="indefinite">{t('remote.autoRestoreIndefinite', 'Keep at phone size (default)')}</option>
          <option value="60000">{t('remote.autoRestore1m', 'After 1 minute')}</option>
          <option value="300000">{t('remote.autoRestore5m', 'After 5 minutes')}</option>
          <option value="1800000">{t('remote.autoRestore30m', 'After 30 minutes')}</option>
        </select>
      </div>

      <div className="space-y-2">
        <div className="font-medium text-[#e5e5e5]">{t('remote.pairedDevicesTitle', 'Paired Devices (LAN)')}</div>
        {(data?.items.length ?? 0) === 0 && (
          <div className="text-[11px] text-[#737373]">
            {t('remote.noDevices', 'No mobile devices have been paired yet.')}
          </div>
        )}
        {data?.items.map((dev) => {
          const revoked = !!dev.revoked_at;
          return (
            <div
              key={dev.id}
              className={`p-2.5 rounded-lg border space-y-1 ${
                revoked ? 'border-white/[0.04] bg-[#141414] opacity-55' : 'border-white/[0.07] bg-[#1c1c1c]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#f0f0f0]">{dev.device_name}</span>
                {revoked ? (
                  <span className="text-[10px] text-red-400">{t('remote.revokedBadge', 'Revoked')}</span>
                ) : (
                  <button
                    onClick={() => handleRevoke(dev.id, dev.device_name)}
                    title={t('remote.revokeConfirmBtn', 'Revoke Access')}
                    className="p-1 text-[#acacac] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="text-[10px] text-[#737373]">
                {t('remote.permissionsLabel', 'Permissions:')} {dev.permissions.join(', ')}
              </div>
            </div>
          );
        })}
      </div>
      </div></details>
    </div>
  );
};
