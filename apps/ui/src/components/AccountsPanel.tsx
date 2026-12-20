import { ModalSurface, RetainedOverlay } from './overlays/RadixOverlays';
import {useDocumentVisible} from '../hooks/useDocumentVisible';
import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, TerminalInfo } from '../api/client';
import { showConfirm, showPrompt } from './AppDialog';
import { FolderPickerModal } from './FolderPickerModal';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { formatResetCountdown, useUsagePercentMode, QuotaMeterRow } from './UsagePanel';
import { useTranslation } from '../i18n';
import { buildAgentLaunchCommand } from '../utils/settings';
import { shortPlanLabel } from '../utils/accountPlans';
import {
  AlertTriangle,
  Check,
  Download,
  FolderOpen,
  LogIn,
  Pencil,
  Plus,
  RefreshCw,
  Terminal as TerminalIcon,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

interface AccountsPanelProps {
  onOpenTerminal: (term: TerminalInfo) => void;
}

export const AccountsPanel: React.FC<AccountsPanelProps> = ({ onOpenTerminal }) => {
  const visible=useDocumentVisible();
  const qc = useQueryClient();
  const { t } = useTranslation();
  const { data: accData } = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts });
  const { data: historySharing } = useQuery({ queryKey: ['codex-history-sharing'], queryFn: api.codexHistorySharing });
  const { data: capData } = useQuery({ queryKey: ['capabilities'], queryFn: api.capabilities });
  const { data: usageData } = useQuery({
    queryKey: ['usage', '30d'],
    queryFn: () => api.getUsage('30d', false),
    enabled:visible,staleTime:30_000,refetchOnWindowFocus:true,refetchIntervalInBackground:false,
    refetchInterval: 60_000,
  });
  const usageMode = useUsagePercentMode();

  const [mode, setMode] = useState<'idle' | 'add' | 'import'>('idle');
  const backupInput = useRef<HTMLInputElement>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState('');
  const exportBackup = async () => {
    setBackupBusy(true); setErr(null); setBackupMessage('');
    try {
      const backup = await api.exportAccounts();
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url; link.download = 'tako-accounts-backup.json';
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBackupBusy(false); }
  };
  const importBackup = async (file: File) => {
    setBackupBusy(true); setErr(null); setBackupMessage('');
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error(t('accounts.backupTooLarge', 'Backup file exceeds 16 MB.'));
      const result = await api.importAccounts(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      setBackupMessage(t('accounts.backupResult', 'Imported: {{imported}} · Skipped: {{skipped}}', { imported: result.imported, skipped: result.skipped }));
      if (result.errors.length) setErr(result.errors.join('; '));
      await qc.invalidateQueries({ queryKey: ['accounts'] });
      void qc.invalidateQueries({ queryKey: ['usage'] });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBackupBusy(false); }
  };
  const [newName, setNewName] = useState('');
  const [authMethod, setAuthMethod] = useState<'browser' | 'device'>('browser');
  const [importName, setImportName] = useState('');
  const [importPath, setImportPath] = useState('');
  const [browsingFolder, setBrowsingFolder] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [agyNotice, setAgyNotice] = useState<string | null>(null);

  const accounts = (accData?.items ?? []).filter((a) => a.provider === 'codex');
  const agyAccounts = (accData?.items ?? []).filter((a) => a.provider === 'antigravity');

  useEffect(() => {
    if (mode === 'idle' || browsingFolder) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMode('idle');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, browsingFolder]);

  const handleSetDefault = async (acc: Account) => {
    if (acc.is_global_default || busyId) return;
    setBusyId(`select:${acc.id}`);
    setErr(null);
    try {
      await api.updateAccount(acc.id, { is_global_default: true });
      qc.invalidateQueries({ queryKey: ['accounts'] });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleHistorySharing = async (enabled: boolean) => {
    if (busyId) return;
    setBusyId('history-sharing');
    setErr(null);
    try {
      await api.setCodexHistorySharing(enabled);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['codex-history-sharing'] }),
        qc.invalidateQueries({ queryKey: ['accounts'] }),
        qc.invalidateQueries({ queryKey: ['sessions'] }),
      ]);
    } catch (error: any) {
      setErr(error.message);
      await qc.invalidateQueries({ queryKey: ['codex-history-sharing'] });
    } finally { setBusyId(null); }
  };

  const handleRename = async (e: React.MouseEvent, acc: Account) => {
    e.stopPropagation();
    const next = await showPrompt({
      title: t('accounts.renamePromptTitle', 'Rename Codex Account'),
      description: t('accounts.renamePromptDesc', 'Enter a new display name for "{{name}}":', { name: acc.display_name }),
      defaultValue: acc.display_name,
      allowEmpty: true,
      placeholder: t('accounts.autoEmailName', 'Use account email'),
      confirmLabel: t('app.saveName', 'Save name'),
    });
    if (next === null || next.trim() === acc.display_name) return;
    setBusyId(`rename:${acc.id}`);
    try {
      await api.updateAccount(acc.id, { display_name: next.trim() });
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      qc.invalidateQueries({ queryKey: ['usage'] });
    } catch (err: any) {
      setErr(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleCheck = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setBusyId(`check:${id}`);
    try {
      await api.checkAccount(id);
      qc.invalidateQueries({ queryKey: ['accounts'] });
      void api.getUsage('30d', true).then((fresh) => {
        qc.setQueryData(['usage', '30d'], fresh);
        void qc.invalidateQueries({ queryKey: ['accounts'] });
      }).catch((e: Error) => setErr(e.message));
    } finally {
      setBusyId(null);
    }
  };

  const handleReloginCodex = async (e: React.MouseEvent, acc: Account) => {
    e.stopPropagation();
    if (busyId) return;
    setBusyId(`relogin:${acc.id}`);
    setErr(null);
    try {
      const result = await api.reloginCodexAccount(acc.id);
      onOpenTerminal(result.terminal);
    } catch (ex: any) {
      setErr(ex.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncAgy = async () => {
    if (busyId) return;
    setBusyId('agy:sync');
    setErr(null);
    setAgyNotice(null);
    try {
      const res = await api.syncAntigravityAccount();
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      qc.invalidateQueries({ queryKey: ['usage'] });
      if (res.account) {
        setAgyNotice(
          t('accounts.agySyncedMsg', 'Saved active Antigravity account: {{email}}', {
            email: res.account.display_name,
          }),
        );
      } else {
        setAgyNotice(
          t('accounts.agyNoActiveToken', 'No signed-in Antigravity credentials found. Use Add account to sign in.'),
        );
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleAddAgy = async () => {
    if (busyId) return;
    setBusyId('agy:add');
    setErr(null);
    setAgyNotice(null);
    try {
      const res = await api.addAntigravityAccount();
      qc.invalidateQueries({ queryKey: ['accounts'] });
      setAgyNotice(
        t(
          'accounts.agyLoginStartedMsg',
          'Sign in to the new Google account in the terminal. Tako will save it automatically.',
        ),
      );
      onOpenTerminal(res.terminal);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleSwitchAgy = async (acc: Account) => {
    if (acc.is_active || busyId) return;
    setBusyId(`agy:switch:${acc.id}`);
    setErr(null);
    setAgyNotice(null);
    try {
      await api.switchAntigravityAccount(acc.id);
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
      void api.getUsage('30d', true).then((fresh) => {
        qc.setQueryData(['usage', '30d'], fresh);
      });
      setAgyNotice(
        t('accounts.agySwitchedMsg', 'Switched active Antigravity account to {{email}} (applies to new agy sessions).', {
          email: acc.display_name,
        }),
      );
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string, name: string) => {
    e.stopPropagation();
    const account = [...accounts, ...agyAccounts].find((item) => item.id === id);
    if (account?.provider === 'antigravity' && account.is_active) {
      setErr(t('accounts.agyRemoveActive', 'Switch Antigravity to another account before removing the active account.'));
      return;
    }
    const ok = await showConfirm({
      title: t('accounts.removeConfirmTitle', 'Remove account "{{name}}"?', { name }),
      description: account?.provider === 'antigravity'
        ? t('accounts.removeAgyConfirmDesc', 'The saved Antigravity credentials will be removed from Tako.')
        : account?.source_type === 'managed'
          ? t('accounts.removeManagedCodexDesc', 'The saved login will be removed. Session history will be kept.')
          : t('accounts.removeConfirmDesc', 'This account will be removed from Tako. The original CODEX_HOME directory and session data on disk will NOT be deleted.'),
      confirmLabel: t('accounts.removeConfirmBtn', 'Remove Account'),
      danger: true,
    });
    if (!ok) return;
    setBusyId(`del:${id}`);
    try {
      await api.deleteAccount(id);
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['usage'] });
    } catch (error: any) {
      setErr(error.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleAddCodex = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyId('adding');
    setErr(null);
    try {
      const res = await api.createCodexAccount(newName.trim(), authMethod === 'device');
      setNewName('');
      setMode('idle');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      onOpenTerminal(res.terminal);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleBrowseHome = async () => {
    if (window.takoDesktop?.PickFolder) {
      const picked = await window.takoDesktop.PickFolder();
      if (picked) setImportPath(picked);
      return;
    }
    setBrowsingFolder(true);
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPath = importPath.trim().replace(/^"(.*)"$/, '$1');
    if (!cleanPath) return;
    setBusyId('importing');
    setErr(null);
    try {
      await api.importCodexHome(importName.trim(), cleanPath);
      setImportName('');
      setImportPath('');
      setMode('idle');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="p-3.5 space-y-6 overflow-y-auto h-full text-xs bg-[#171717] select-none">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" disabled={backupBusy || !!busyId} onClick={() => backupInput.current?.click()} className="px-2.5 py-1 rounded-md text-[11px] font-medium border bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-[#c4c4c4] hover:text-[#f0f0f0] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
            <Upload className="w-3 h-3 text-[#9e9e9e]" />
            <span>{t('accounts.importBackup', 'Import accounts')}</span>
          </button>
          <button type="button" disabled={backupBusy || !!busyId} onClick={() => void exportBackup()} className="px-2.5 py-1 rounded-md text-[11px] font-medium border bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-[#c4c4c4] hover:text-[#f0f0f0] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
            <Download className="w-3 h-3 text-[#9e9e9e]" />
            <span>{t('accounts.exportBackup', 'Export accounts')}</span>
          </button>
          <input ref={backupInput} type="file" accept=".json,application/json" className="hidden" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importBackup(file); }} />
        </div>
        <p className="text-[#a3a3a3]">{t('accounts.backupPrivacy', 'Backup files contain login credentials. Keep them private. Import skips saved logins and preserves your current default account.')}</p>
        {backupMessage && <p role="status" className="text-green-400">{backupMessage}</p>}
      </div>
      {err && (
        <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-red-950/50 border border-red-900/70 text-red-300">
          <span>{err}</span>
          <button onClick={() => setErr(null)} className="p-0.5 text-red-400 hover:text-red-200 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* SECTION 1: OPENAI CODEX (Tako AccountsPane style) */}
      <section className="space-y-3">
        {/* Section Header + Compact Action Toolbar */}
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <OpenAIIcon className="w-4 h-4 text-[#f0f0f0]" />
              <span className="text-[13px] font-semibold text-[#f0f0f0]">Codex</span>
              {capData?.codex.version && (
                <span className="text-[10px] font-mono text-[#737373]">{capData.codex.version}</span>
              )}
            </div>
            <p className="text-[11px] text-[#acacac] leading-relaxed">
              {t(
                'accounts.codexDesc',
                'Each account keeps an isolated CODEX_HOME directory on this machine. Click an account to set it as default.',
              )}
            </p>
            {historySharing?.enabled && <div className="text-[10.5px] text-[#737373]">
              {t('accounts.codexSharedSessionsNote', 'Shared sessions (cross-account Native Resume):')}{' '}
              <code className="font-mono text-[#acacac] select-text break-all">
                %USERPROFILE%\.codex\sessions
              </code>
            </div>}
            <label className="flex items-center gap-2 text-[11px] text-[#acacac]">
              <input type="checkbox" checked={historySharing?.enabled ?? false} disabled={!historySharing || !!busyId}
                onChange={(event) => void handleHistorySharing(event.target.checked)} />
              {t('accounts.shareCodexHistory', 'Share Codex history across accounts')}
            </label>
          </div>
        </div>

        {/* Action Bar: "Import from home…" + "+ Add account" */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] font-medium text-[#a3a3a3]">
            {t('accounts.accountsCount', 'Accounts ({{count}})', { count: accounts.length })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setErr(null);
                setMode('import');
              }}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium border bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-[#c4c4c4] hover:text-[#f0f0f0] flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3 h-3 text-[#9e9e9e]" />
              <span>{t('accounts.importFromHome', 'Import from home…')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setErr(null);
                setMode('add');
              }}
              className="px-2.5 py-1 rounded-md text-[11px] font-medium border bg-[#f0f0f0] hover:bg-white text-[#141414] border-transparent flex items-center gap-1 transition-colors cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              <span>{t('accounts.addAccount', 'Add account')}</span>
            </button>
          </div>
        </div>

        {/* Account List (Tako Selectable Account Rows) */}
        <div className="space-y-1.5">
          {accounts.map((acc) => {
            const isActive = acc.is_global_default;
            const isReady = acc.status === 'ready';
            const isChecking = busyId === `check:${acc.id}`;
            const quota = usageData?.codex_accounts?.find((q) => q.account_id === acc.id);
            const isExpired =
              quota?.status === 'error' && /401|expired|sign in/i.test(quota.error ?? '');

            return (
              <div
                key={acc.id}
                onClick={() => handleSetDefault(acc)}
                title={
                  isActive
                    ? t('accounts.activeDefaultTooltip', 'Current default Codex account')
                    : t('accounts.clickToSetDefaultTooltip', 'Click to set as default Codex account')
                }
                className={`group flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                  isActive
                    ? 'border-white/[0.16] bg-[#242424]'
                    : 'border-white/[0.07] bg-[#1c1c1c]/60 hover:border-white/[0.12] hover:bg-[#1f1f1f]'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  {/* Row 1: Status dot + Display Name + Plan/Workspace badge + Source badge + Active badge */}
                  <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        isReady && !isExpired ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    <span className="font-medium text-xs text-[#f0f0f0] break-all sm:truncate">
                      {acc.display_name}
                    </span>
                    {acc.plan_label && (
                      <span title={acc.plan_label} className="px-1.5 py-0 rounded text-[10px] font-medium bg-white/[0.08] text-[#e5e5e5] border border-white/[0.11]">
                        {shortPlanLabel(acc.plan_label)}
                      </span>
                    )}
                    {acc.workspace_label && acc.workspace_label !== acc.plan_label && (
                      <span className="px-1.5 py-0 rounded text-[10px] bg-white/[0.05] text-[#c4c4c4] border border-white/[0.07]">
                        {acc.workspace_label}
                      </span>
                    )}
                    <span className="px-1.5 py-0 rounded text-[10px] bg-white/[0.04] text-[#acacac] border border-white/[0.06]">
                      {acc.source_type === 'imported'
                        ? t('accounts.sourceImported', 'System / Home')
                        : t('accounts.sourceManaged', 'Managed')}
                    </span>
                    {isActive && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded text-[10px] font-medium bg-white/[0.1] text-[#f0f0f0] border border-white/[0.12]">
                        <Check className="w-2.5 h-2.5 text-emerald-400" /> {t('common.active', 'Active')}
                      </span>
                    )}
                  </div>

                  {/* Row 2: Subtitle with Email (only if distinct from display name) • Home Path */}
                  {(() => {
                    const showDistinctEmail =
                      Boolean(acc.email) &&
                      acc.email!.trim().toLowerCase() !== acc.display_name.trim().toLowerCase();
                    const showStatus = !acc.email && Boolean(acc.status_reason || acc.status);
                    const hasLeading = showDistinctEmail || showStatus;
                    if (!hasLeading && !acc.home_path) return null;
                    return (
                      <div className="flex items-center gap-1.5 text-[11px] text-[#acacac] min-w-0 pl-0 sm:pl-3.5 flex-wrap">
                        {showDistinctEmail ? (
                          <span className="text-[#c4c4c4] font-medium break-all sm:truncate">{acc.email}</span>
                        ) : showStatus ? (
                          <span className="shrink-0 text-[#a3a3a3]">{acc.status_reason || acc.status}</span>
                        ) : null}
                        {acc.home_path && (
                          <>
                            {hasLeading && <span className="opacity-40 shrink-0">•</span>}
                            <span className="font-mono text-[10px] text-[#737373] break-all sm:truncate" title={acc.home_path}>
                              {acc.home_path}
                            </span>
                          </>
                        )}
                      </div>
                    );
                  })()}

                  {/* Row 3: Live Rate Limit Windows (5h & Weekly) directly inside account card */}
                  {quota?.status === 'ok' && (quota.session_window || quota.weekly_window) && (
                    <div className="pl-0 sm:pl-3.5 pt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] text-[#acacac] font-mono">
                      {quota.session_window && (
                        <div className="flex items-center gap-1.5" title={quota.session_window.resets_at ? `Resets in ${formatResetCountdown(quota.session_window.resets_at)}` : undefined}>
                          <span className="text-[#737373]">5h:</span>
                          <div className="w-10 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#e5e5e5]"
                              style={{
                                width: `${usageMode === 'remaining' ? quota.session_window.remaining_percent : quota.session_window.used_percent}%`,
                              }}
                            />
                          </div>
                          <span className="text-[#e5e5e5]">
                            {Math.round(usageMode === 'remaining' ? quota.session_window.remaining_percent : quota.session_window.used_percent)}%{' '}
                            {usageMode === 'remaining' ? t('accounts.left', 'left') : t('accounts.used', 'used')}
                          </span>
                        </div>
                      )}
                      {quota.weekly_window && (
                        <div className="flex items-center gap-1.5" title={quota.weekly_window.resets_at ? `Resets in ${formatResetCountdown(quota.weekly_window.resets_at)}` : undefined}>
                          <span className="text-[#737373]">7d:</span>
                          <div className="w-10 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#e5e5e5]"
                              style={{
                                width: `${usageMode === 'remaining' ? quota.weekly_window.remaining_percent : quota.weekly_window.used_percent}%`,
                              }}
                            />
                          </div>
                          <span className="text-[#e5e5e5]">
                            {Math.round(usageMode === 'remaining' ? quota.weekly_window.remaining_percent : quota.weekly_window.used_percent)}%{' '}
                            {usageMode === 'remaining' ? t('accounts.left', 'left') : t('accounts.used', 'used')}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {quota?.status === 'error' && (
                    <div
                      className="pl-0 sm:pl-3.5 pt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-amber-300/90"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="inline-flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 shrink-0 text-amber-400" />
                        <span>
                          {isExpired
                            ? t('accounts.sessionExpiredHint', 'Session expired — sign in again')
                            : quota.error}
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={(e) => handleReloginCodex(e, acc)}
                        className="inline-flex items-center gap-1 rounded-md border border-amber-400/30 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-40 px-2 py-0.5 text-[10px] font-medium text-amber-200 transition-colors cursor-pointer"
                      >
                        <LogIn className="w-2.5 h-2.5" />
                        <span>{t('accounts.reloginBtn', 'Re-login')}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Right Maintenance Actions (Full-width footer bar on mobile, right ghost actions on desktop) */}
                <div
                  className="flex items-center justify-end gap-1.5 sm:gap-0.5 pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-t-0 shrink-0 opacity-90 sm:opacity-75 sm:group-hover:opacity-100 transition-opacity"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={(e) => handleRename(e, acc)}
                    title={t('accounts.renameTooltip', 'Rename display label')}
                    className="p-2 sm:p-1.5 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleCheck(e, acc.id)}
                    title={t('accounts.recheckTooltip', 'Recheck authentication status')}
                    className="p-2 sm:p-1.5 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 sm:w-3 sm:h-3 ${isChecking ? 'animate-spin text-[#f0f0f0]' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleDelete(e, acc.id, acc.display_name)}
                    title={t('accounts.removeTooltip', 'Remove account from Tako')}
                    className="p-2 sm:p-1.5 rounded-md text-[#acacac] hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <div className="border-t border-white/[0.07]" />

      {/* SECTION 2: GOOGLE ANTIGRAVITY (Multi-Profile Switcher) */}
      <section className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <AntigravityIcon className="w-4 h-4 shrink-0" />
              <span className="text-[13px] font-semibold text-[#f0f0f0]">Antigravity</span>
              {capData?.antigravity.version && (
                <span className="text-[10px] font-mono text-[#737373]">agy {capData.antigravity.version}</span>
              )}
              {!capData?.antigravity.installed && (
                <span className="px-1.5 py-0 rounded text-[10px] bg-white/[0.05] text-[#9e9e9e] border border-white/[0.06]">
                  {t('accounts.notFound', 'Not found')}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#acacac] leading-relaxed">
              {t(
                'accounts.agyMultiDesc',
                'Switch between saved Google accounts for local agy CLI. Click an account to activate it for new sessions.',
              )}
            </p>
            <div className="text-[10.5px] text-[#737373]">
              {t('accounts.storageLocationLabel', 'Stored locally at:')}{' '}
              <code className="font-mono text-[#acacac] select-text break-all">
                %USERPROFILE%\.tako\homes\antigravity\
              </code>
            </div>
          </div>
        </div>

        {/* Action Bar: "Sync current" + "+ Add account" */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] font-medium text-[#a3a3a3]">
            {t('accounts.accountsCount', 'Accounts ({{count}})', { count: agyAccounts.length })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busyId !== null}
              onClick={handleSyncAgy}
              className="px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-medium border bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-40 border-white/[0.08] text-[#c4c4c4] hover:text-[#f0f0f0] flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 text-[#9e9e9e] shrink-0 ${busyId === 'agy:sync' ? 'animate-spin' : ''}`} />
              <span>{t('accounts.saveCurrentAgy', 'Save current account')}</span>
            </button>

            {capData?.antigravity.installed && (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={handleAddAgy}
                className="px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-medium border bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#141414] border-transparent flex items-center gap-1 transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3 shrink-0" />
                <span>{t('accounts.addAccount', 'Add account')}</span>
              </button>
            )}
          </div>
        </div>

        {agyNotice && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-[11px] text-[#d4d4d4]">
            <span>{agyNotice}</span>
            <button
              type="button"
              onClick={() => setAgyNotice(null)}
              className="p-0.5 text-[#acacac] hover:text-[#f0f0f0] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Antigravity Account Cards */}
        <div className="space-y-1.5">
          {agyAccounts.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.08] bg-[#1c1c1c]/40 px-3 py-3 flex items-center justify-between gap-3">
              <div className="text-[11px] text-[#acacac]">
                {t(
                  'accounts.agyEmptyHint',
                  'No Antigravity accounts saved yet. Click "Sync current" to save your active agy CLI login, or "+ Add account" to sign in.',
                )}
              </div>
            </div>
          ) : (
            agyAccounts.map((acc) => {
              const isActive = acc.is_active === true;
              const isSwitching = busyId === `agy:switch:${acc.id}`;
              const agyQuota =
                usageData?.antigravity_accounts?.find((q) => q.account_id === acc.id) ??
                (isActive ? usageData?.antigravity : undefined);
              const planLabel = agyQuota?.plan_label || acc.plan_label || agyQuota?.plan_type;
              return (
                <div
                  key={acc.id}
                  onClick={() => handleSwitchAgy(acc)}
                  title={
                    isActive
                      ? t('accounts.agyActiveTooltip', 'Currently active Antigravity account')
                      : t('accounts.agyClickSwitchTooltip', 'Click to switch active Antigravity account')
                  }
                  className={`group flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                    isActive
                      ? 'border-white/[0.16] bg-[#242424]'
                      : 'border-white/[0.07] bg-[#1c1c1c]/60 hover:border-white/[0.12] hover:bg-[#1f1f1f]'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    {/* Row 1: Status dot + Display Name + Workspace badge + Source badge + Active badge (matching Codex) */}
                    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          agyQuota?.status === 'error' ? 'bg-amber-400' : 'bg-emerald-400'
                        }`}
                      />
                      <span className="font-medium text-xs text-[#f0f0f0] break-all sm:truncate">
                        {acc.display_name}
                      </span>
                      {planLabel && (
                        <span title={planLabel} className="px-1.5 py-0 rounded text-[10px] font-medium bg-white/[0.08] text-[#e5e5e5] border border-white/[0.11]">
                          {shortPlanLabel(planLabel)}
                        </span>
                      )}
                      {acc.workspace_label && acc.workspace_label !== planLabel && (
                        <span className="px-1.5 py-0 rounded text-[10px] bg-white/[0.05] text-[#c4c4c4] border border-white/[0.07]">
                          {acc.workspace_label}
                        </span>
                      )}
                      <span title={t('accounts.managedTooltip', 'Login credentials are stored and managed by Tako in a separate local directory.')} className="px-1.5 py-0 rounded text-[10px] bg-white/[0.04] text-[#acacac] border border-white/[0.06]">
                        {t('accounts.sourceManaged', 'Managed')}
                      </span>
                      {isActive && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded text-[10px] font-medium bg-white/[0.1] text-[#f0f0f0] border border-white/[0.12]">
                          <Check className="w-2.5 h-2.5 text-emerald-400" /> {t('common.active', 'Active')}
                        </span>
                      )}
                      {!isActive && acc.is_global_default && (
                        <span className="text-[10px] text-[#acacac]">{t('accounts.agySelected', 'Selected')}</span>
                      )}
                      {isSwitching && (
                        <span className="text-[10px] text-[#acacac] inline-flex items-center gap-1">
                          <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                          <span>{t('accounts.switching', 'Switching...')}</span>
                        </span>
                      )}
                    </div>

                    {/* Row 2: Subtitle with Email (if distinct) • Home Path (matching Codex) */}
                    {(() => {
                      const showDistinctEmail =
                        Boolean(acc.email) &&
                        acc.email!.trim().toLowerCase() !== acc.display_name.trim().toLowerCase();
                      if (!showDistinctEmail && !acc.home_path) return null;
                      return (
                        <div className="flex items-center gap-1.5 text-[11px] text-[#acacac] min-w-0 pl-0 sm:pl-3.5 flex-wrap">
                          {showDistinctEmail && (
                            <span className="text-[#c4c4c4] font-medium break-all sm:truncate">{acc.email}</span>
                          )}
                          {acc.home_path && (
                            <>
                              {showDistinctEmail && <span className="opacity-40 shrink-0">•</span>}
                              <span className="font-mono text-[10px] text-[#737373] break-all sm:truncate" title={acc.home_path}>
                                {acc.home_path}
                              </span>
                            </>
                          )}
                        </div>
                      );
                    })()}

                    {agyQuota?.cached && (
                      <div className="pl-0 sm:pl-3.5 pt-1 text-[10px] text-[#737373]" title={new Date(agyQuota.updated_at).toLocaleString()}>
                        {t('accounts.agyCachedQuota', 'Last recorded usage · refresh to retry')}
                      </div>
                    )}
                    {agyQuota?.status !== 'ok' && agyQuota?.error && (
                      <div className="pl-0 sm:pl-3.5 pt-1 text-[11px] text-[#acacac]">{agyQuota.error}</div>
                    )}
                    {acc.status === 'unavailable' && acc.status_reason && (
                      <div className="pl-0 sm:pl-3.5 pt-1 text-[11px] text-[#acacac]">{acc.status_reason}</div>
                    )}
                    {/* Row 3: Compact inline quota bars matching Codex (5h / 7d pills) */}
                    {agyQuota?.status === 'ok' && (agyQuota.buckets?.length ?? 0) > 0 && (() => {
                      const orderedBuckets = [...agyQuota.buckets!].sort((a, b) => {
                        const groupRank = (g?: string) => (/gemini/i.test(g || '') ? 0 : 1);
                        const ga = groupRank(a.group || a.name);
                        const gb = groupRank(b.group || b.name);
                        if (ga !== gb) return ga - gb;
                        return (a.window_minutes || 99999) - (b.window_minutes || 99999);
                      });
                      const shortBucketLabel = (b: { name: string; group?: string; window_minutes: number }) => {
                        const grp = /gemini/i.test(b.group || b.name)
                          ? 'Gemini'
                          : /claude|gpt/i.test(b.group || b.name)
                            ? 'Claude/GPT'
                            : (b.group || b.name);
                        const win = b.window_minutes === 300 ? '5h' : b.window_minutes === 10080 ? '7d' : '';
                        return win ? `${grp} ${win}:` : `${grp}:`;
                      };
                      return (
                        <div className="pl-0 sm:pl-3.5 pt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] text-[#acacac] font-mono">
                          {orderedBuckets.map((b) => {
                            const pct = usageMode === 'remaining' ? b.remaining_percent : b.used_percent;
                            const resetTip = b.resets_at
                              ? `${b.name} · Resets in ${formatResetCountdown(b.resets_at)}`
                              : b.name;
                            return (
                              <div key={b.id} className="flex items-center gap-1.5" title={resetTip}>
                                <span className="text-[#737373]">{shortBucketLabel(b)}</span>
                                <div className="w-10 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-[#e5e5e5]"
                                    style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                                  />
                                </div>
                                <span className="text-[#e5e5e5]">
                                  {Math.round(pct)}%{' '}
                                  {usageMode === 'remaining' ? t('accounts.left', 'left') : t('accounts.used', 'used')}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Right Maintenance Actions (compact icon buttons matching Codex) */}
                  <div
                    className="flex items-center justify-end gap-1.5 sm:gap-0.5 pt-2 sm:pt-0 border-t border-white/[0.06] sm:border-t-0 shrink-0 opacity-90 sm:opacity-75 sm:group-hover:opacity-100 transition-opacity"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isActive && capData?.antigravity.installed && (
                      <button
                        type="button"
                        onClick={async () => {
                          const trm = await api.createTerminal({
                            command: buildAgentLaunchCommand('antigravity'),
                            title: 'agy',
                          });
                          onOpenTerminal(trm);
                        }}
                        title={t('accounts.launchAgy', 'Launch agy')}
                        className="p-2 sm:p-1.5 rounded-md text-[#c4c4c4] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
                      >
                        <TerminalIcon className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!!busyId}
                      onClick={async () => {
                        setBusyId(`agy:refresh:${acc.id}`);
                        setErr(null);
                        try {
                          const fresh = await api.getUsage('30d', true);
                          qc.setQueryData(['usage', '30d'], fresh);
                          await qc.invalidateQueries({ queryKey: ['accounts'] });
                        } catch (e) {
                          setErr(e instanceof Error ? e.message : String(e));
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      title={t('accounts.refreshAgy', 'Refresh subscription and quota')}
                      className="p-2 sm:p-1.5 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 sm:w-3 sm:h-3 ${busyId === `agy:refresh:${acc.id}` ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleRename(e, acc)}
                      title={t('accounts.renameTooltip', 'Rename display label')}
                      className="p-2 sm:p-1.5 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, acc.id, acc.display_name)}
                      title={t('accounts.removeTooltip', 'Remove account from Tako')}
                      className="p-2 sm:p-1.5 rounded-md text-[#acacac] hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <RetainedOverlay>{(browsingFolder) && <FolderPickerModal
        open={browsingFolder}
        title={t('accounts.pickCodexHomeTitle', 'Select CODEX_HOME Directory')}
        initialPath={importPath || undefined}
        highlightCodexHome
        onClose={() => setBrowsingFolder(false)}
        onSelect={(picked) => setImportPath(picked)}
      />}</RetainedOverlay>

      {/* MODAL: ADD OR IMPORT CODEX ACCOUNT */}
      <RetainedOverlay>{mode !== 'idle' && (
        <ModalSurface className="fixed inset-0 z-[65] flex items-center justify-center tako-backdrop p-4 select-none" onClose={() => setMode('idle')}>
          <div
            className="w-full max-w-md rounded-[10px] tako-dialog overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header with Tab Switcher between Add Account & Import from Home */}
            <div className="px-3 sm:px-4 py-3 border-b border-white/[0.08] bg-white/[0.02] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0a0a0a] border border-white/[0.08] min-w-0 flex-1 sm:flex-initial overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => {
                    setErr(null);
                    setMode('add');
                  }}
                  className={`px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    mode === 'add' ? 'bg-[#262626] text-[#f0f0f0]' : 'text-[#acacac] hover:text-[#e5e5e5]'
                  }`}
                >
                  <Plus className="w-3 h-3 shrink-0" />
                  <span>{t('accounts.addNewAccountTab', 'Add new account')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErr(null);
                    setMode('import');
                  }}
                  className={`px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    mode === 'import' ? 'bg-[#262626] text-[#f0f0f0]' : 'text-[#acacac] hover:text-[#e5e5e5]'
                  }`}
                >
                  <FolderOpen className="w-3 h-3 shrink-0" />
                  <span>{t('accounts.importFromHome', 'Import from home…')}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setMode('idle')}
                className="p-1.5 sm:p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {err && (
              <div className="mx-4 mt-3.5 flex items-center justify-between gap-2 p-2.5 rounded-lg bg-red-950/50 border border-red-900/70 text-red-300 text-[11px]">
                <span>{err}</span>
                <button onClick={() => setErr(null)} className="p-0.5 text-red-400 hover:text-red-200 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {mode === 'add' ? (
              <form onSubmit={handleAddCodex} className="p-4 space-y-4">
                <div className="space-y-1.5">
                  <p className="text-[11px] text-[#acacac] leading-relaxed">
                    {t(
                      'accounts.addAccountDesc',
                      'Creates a new isolated CODEX_HOME directory and starts the sign-in flow directly in a Tako Terminal.',
                    )}
                  </p>
                  <div className="rounded-md border border-white/[0.07] bg-white/[0.025] px-2.5 py-1.5 text-[10.5px] text-[#acacac]">
                    <span>{t('accounts.storageLocationLabel', 'Stored locally at:')}{' '}</span>
                    <code className="font-mono text-[#c4c4c4] select-text break-all">
                      %USERPROFILE%\.tako\homes\codex\acc_&lt;id&gt;
                    </code>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-[#c4c4c4]">
                    {t('accounts.accountLabel', 'Account label')}{' '}
                    <span className="text-[#737373] font-normal">{t('common.optional', '[Optional]')}</span>
                  </label>
                  <input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={t('accounts.autoEmailName', 'Use account email')}
                    autoFocus
                    className="w-full px-3 py-2 rounded-lg bg-[#0a0a0a] border border-white/[0.1] text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.25]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-[#c4c4c4]">
                    {t('accounts.signInMethod', 'Sign-in method')}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-0.5 rounded-lg bg-[#0a0a0a] border border-white/[0.08]">
                    <button
                      type="button"
                      onClick={() => setAuthMethod('browser')}
                      className={`py-1.5 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        authMethod === 'browser'
                          ? 'bg-[#262626] text-[#f0f0f0]'
                          : 'text-[#acacac] hover:text-[#d4d4d4]'
                      }`}
                    >
                      {t('accounts.browserOAuth', 'Browser OAuth')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthMethod('device')}
                      className={`py-1.5 px-2.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        authMethod === 'device'
                          ? 'bg-[#262626] text-[#f0f0f0]'
                          : 'text-[#acacac] hover:text-[#d4d4d4]'
                      }`}
                    >
                      {t('accounts.deviceCode', 'Device Code (--device-auth)')}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setMode('idle')}
                    className="px-3 py-1.5 rounded-lg text-[11px] font-medium text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.05] cursor-pointer"
                  >
                    {t('common.cancel', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={busyId === 'adding'}
                    className="px-3.5 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#0a0a0a] text-[11px] font-semibold cursor-pointer"
                  >
                    {busyId === 'adding'
                      ? t('accounts.startingSignIn', 'Starting sign-in…')
                      : t('accounts.signInAndAdd', 'Sign in & Add')}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleImport} className="p-4 space-y-4">
                <p className="text-[11px] text-[#acacac] leading-relaxed">
                  {t(
                    'accounts.importCopiedAccountDesc',
                    'Copy sign-in credentials from an existing CODEX_HOME into a managed account. The original home remains unchanged.',
                  )}
                </p>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-[#c4c4c4]">
                    {t('accounts.codexHomeDirLabel', 'Codex home directory')}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      value={importPath}
                      onChange={(e) => setImportPath(e.target.value)}
                      placeholder="C:\Users\Me\.codex-work"
                      autoFocus
                      spellCheck={false}
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0a0a0a] border border-white/[0.1] font-mono text-[11px] text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.25]"
                    />
                    <button
                      type="button"
                      onClick={handleBrowseHome}
                      className="px-3 py-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-[#f0f0f0] text-[11px] font-medium shrink-0 flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[#acacac]" />
                      <span>{t('common.browse', 'Browse…')}</span>
                    </button>
                  </div>
                  <p className="text-[10px] text-[#737373]">
                    {t(
                      'accounts.codexHomeDirHint',
                      'Select the folder containing Codex auth.json / sessions, not individual files.',
                    )}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-[#c4c4c4]">
                    {t('accounts.displayNameLabel', 'Display name')}{' '}
                    <span className="text-[#737373] font-normal">{t('common.optional', '[Optional]')}</span>
                  </label>
                  <input
                    value={importName}
                    onChange={(e) => setImportName(e.target.value)}
                    placeholder={t('accounts.displayNamePlaceholder', 'Auto-detected from folder or email if left blank')}
                    className="w-full px-3 py-2 rounded-lg bg-[#0a0a0a] border border-white/[0.1] text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.25]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setMode('idle')}
                    className="px-3 py-1.5 rounded-lg text-[11px] font-medium text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.05] cursor-pointer"
                  >
                    {t('common.cancel', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={busyId === 'importing' || !importPath.trim()}
                    className="px-3.5 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#0a0a0a] text-[11px] font-semibold cursor-pointer"
                  >
                    {busyId === 'importing'
                      ? t('accounts.importing', 'Importing…')
                      : t('accounts.importAccountBtn', 'Import account')}
                  </button>
                </div>
              </form>
            )}
          </div>
        </ModalSurface>
      )}</RetainedOverlay>
    </div>
  );
};
