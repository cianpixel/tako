import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useTranslation } from '../i18n';
import { showAlert, showConfirm } from './AppDialog';

export function formatUpdateSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function useUpdateStatus(enabled = false) {
  const release = useQuery({ queryKey: ['update'], queryFn: api.checkUpdate, enabled, staleTime: 24 * 60 * 60 * 1000, refetchInterval: 24 * 60 * 60 * 1000, retry: false });
  const native = useQuery({ queryKey: ['desktop-update'], queryFn: () => window.takoDesktop!.UpdateStatus(), enabled: !!window.takoDesktop, refetchInterval: (query) => query.state.data?.state === 'downloading' ? 1200 : false, retry: false });
  const qc = useQueryClient();
  const { t } = useTranslation();
  const download = useMutation({ mutationFn: (version: string) => window.takoDesktop!.DownloadUpdate(version), onSettled: () => void qc.invalidateQueries({ queryKey: ['desktop-update'] }) });
  const install = async () => {
    const description = /linux/i.test(navigator.userAgent)
      ? 'Tako will close and stop its daemon and active terminals. The system package installer will open to finish the update.'
      : t('update.installWarning', 'Tako will close and stop its daemon and all running terminal sessions. Save your work and select your existing installation folder in the installer.');
    const confirmed = await showConfirm({ title: t('update.installTitle', 'Install update?'), description, confirmLabel: t('update.install', 'Install update'), cancelLabel: t('common.cancel', 'Cancel') });
    if (!confirmed) return;
    try { await window.takoDesktop!.InstallUpdate(); }
    catch (err) { void showAlert({ title: t('update.installFailed', 'Could not open the installer.'), description: err instanceof Error ? err.message : String(err) }); }
  };
  const openRelease = () => {
    const url = release.data?.release_url;
    if (!url) return;
    if (window.takoDesktop) void window.takoDesktop.OpenURL(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };
  return { release, native, download, install, openRelease };
}

export function UpdateCard({ enabled, hostPlatform }: { enabled: boolean; hostPlatform?: string }) {
  const { t } = useTranslation();
  const { release, native, download, install, openRelease } = useUpdateStatus(enabled);
  const [dismissed, setDismissed] = React.useState(() => localStorage.getItem('tako_dismissed_update') || '');
  const [collapsed, setCollapsed] = React.useState(false);
  const version = release.data?.latest_version;
  const state = native.data;
  React.useEffect(() => { setCollapsed(false); }, [version]);
  const active = state?.state === 'downloading' || state?.state === 'downloaded' || state?.state === 'installing' || state?.state === 'error';
  if (collapsed || (!active && (!release.data?.available || !version || dismissed === version))) return null;
  const close = () => { setCollapsed(true); if (version) { localStorage.setItem('tako_dismissed_update', version); setDismissed(version); } };
  return <aside role="status" aria-live="polite" className="fixed bottom-4 right-4 z-[80] w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-white/10 bg-[#252525] p-4 text-sm text-[#f0f0f0] shadow-2xl">
    <div className="flex items-start justify-between gap-3"><strong>{state?.state === 'downloaded' ? t('update.ready', 'Ready to install') : state?.state === 'error' ? t('update.downloadFailed', 'Update download failed') : t('update.title', 'Updates')}</strong><button type="button" aria-label={t('common.close', 'Close')} className="text-lg leading-none text-[#aaa] hover:text-white" onClick={close}>×</button></div>
    <p className="mt-2 text-[#bdbdbd]">{state?.state === 'downloading' ? t('update.downloading', 'Downloading {{percent}}%', { percent: state.percent ?? 0 }) : state?.state === 'downloaded' ? t('update.downloaded', 'Tako {{version}} is downloaded.', { version: state.version ?? '' }) : state?.state === 'installing' ? t('update.installing', 'Opening installer…') : state?.state === 'error' ? state.error : t('update.available', 'Tako {{version}} is available', { version: version ?? '' })}</p>
    {state?.state === 'downloading' && <progress className="mt-3 w-full" max={100} value={state.percent ?? 0} />}
    {state?.state === 'downloading' && !!state.total && <p className="mt-1 text-xs text-[#acacac]">{formatUpdateSize(state.downloaded ?? 0)} / {formatUpdateSize(state.total)}</p>}
    {state?.state === 'downloaded' ? <button type="button" onClick={() => void install()} className="mt-3 w-full rounded-md bg-white px-3 py-2 text-sm font-medium text-black">{t('update.install', 'Install update')}</button> : (state?.state === 'idle' || state?.state === 'error' || !state) && version && window.takoDesktop && (hostPlatform === 'windows' || hostPlatform === 'linux') ? <button type="button" disabled={download.isPending} onClick={() => download.mutate(version)} className="mt-3 w-full rounded-md bg-white px-3 py-2 text-sm font-medium text-black disabled:opacity-50">{t('update.download', 'Download update')}</button> : null}
    {download.isError && <p className="mt-2 text-red-300">{String(download.error)}</p>}
    {release.data?.release_url && <button type="button" onClick={openRelease} className="mt-3 text-xs text-[#bdbdbd] underline">{t('update.viewRelease', 'View release')}</button>}
  </aside>;
}
