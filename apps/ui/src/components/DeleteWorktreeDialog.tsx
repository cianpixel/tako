import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, FolderGit2, Loader2, Trash2, X } from 'lucide-react';
import { api, Worktree } from '../api/client';
import { useTranslation } from '../i18n';
import { pushSyncedPref } from '../utils/syncedPrefs';
import { showAlert } from './AppDialog';

const SKIP_CLEAN_DELETE_KEY = 'tako_skip_clean_wt_delete_confirm_v1';

export function shouldSkipCleanWorktreeDeleteConfirm(): boolean {
  try {
    return localStorage.getItem(SKIP_CLEAN_DELETE_KEY) === '1';
  } catch {
    return false;
  }
}

interface DeleteWorktreeDialogProps {
  projectId: string;
  worktree: Worktree | null;
  runningTerminalIds?: string[];
  onClose: () => void;
  onDeleted: (worktree: Worktree) => void;
}

export const DeleteWorktreeDialog: React.FC<DeleteWorktreeDialogProps> = ({
  projectId,
  worktree,
  runningTerminalIds = [],
  onClose,
  onDeleted,
}) => {
  const { t } = useTranslation();
  const titleId = React.useId();
  const [force, setForce] = useState(false);
  const [dontAskClean, setDontAskClean] = useState(() => shouldSkipCleanWorktreeDeleteConfirm());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const statusQ = useQuery({
    queryKey: ['delete-wt-git-status', worktree?.path],
    queryFn: () => api.workspaceGitStatus(worktree!.path),
    enabled: Boolean(worktree?.path),
    staleTime: 0,
  });
  const removalQ = useQuery({
    queryKey: ['worktree-removal-check', projectId, worktree?.path],
    queryFn: () => api.checkWorktreeRemoval(projectId, worktree!.path),
    enabled: Boolean(worktree?.path), staleTime: 0, retry: false,
  });

  useEffect(() => {
    const onSkipUpdated = () => setDontAskClean(shouldSkipCleanWorktreeDeleteConfirm());
    window.addEventListener('tako:skip-clean-delete-updated', onSkipUpdated);
    return () => window.removeEventListener('tako:skip-clean-delete-updated', onSkipUpdated);
  }, []);

  useEffect(() => {
    if (worktree) {
      // Require explicit user opt-in to force-delete uncommitted changes.
      setForce(false);
      setDontAskClean(shouldSkipCleanWorktreeDeleteConfirm());
      setError(null);
      setBusy(false);
    }
  }, [worktree]);

  useEffect(() => {
    if (!worktree) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [worktree, busy, onClose]);

  if (!worktree) return null;

  const st = statusQ.data;
  const stagedCount = st?.staged?.length ?? 0;
  const unstagedCount = st?.unstaged?.length ?? 0;
  const untrackedCount = st?.untracked?.length ?? 0;
  const totalDirty = st
    ? stagedCount + unstagedCount + untrackedCount
    : worktree.dirty_count;
  const isDirty = totalDirty > 0 || Boolean(removalQ.data?.requires_force);

  const executeDelete = async (useForce: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const check = await api.checkWorktreeRemoval(projectId, worktree.path, useForce);
      if (check.requires_force) {
        setError(check.reason || 'This worktree requires explicit force-delete confirmation.');
        void removalQ.refetch();
        return;
      }
      if (!isDirty) {
        try {
          if (dontAskClean) {
            localStorage.setItem(SKIP_CLEAN_DELETE_KEY, '1');
            pushSyncedPref('skip_clean_wt_delete_confirm', '1');
          } else {
            localStorage.removeItem(SKIP_CLEAN_DELETE_KEY);
            pushSyncedPref('skip_clean_wt_delete_confirm', '0');
          }
        } catch {
          // ignore storage errors
        }
      }
      for (const tid of runningTerminalIds) {
        await api.killTerminal(tid).catch(() => {});
      }
      const result = await api.removeWorktree(projectId, worktree.path, useForce);
      onDeleted(worktree);
      onClose();
      if (result.preserved_branch) {
        void showAlert({ title: t('worktree.commitsPreserved', 'Commits preserved'), description: result.preserved_branch.branch });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      void removalQ.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-xl tako-dialog overflow-hidden text-xs text-[#e5e5e5]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-2 min-w-0">
            <Trash2 className="w-4 h-4 text-rose-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-[#f0f0f0] truncate">
              {t('worktree.deleteTitle', 'Delete Worktree?')}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {/* Target worktree preview */}
          <div className="rounded-lg border border-white/[0.08] bg-[#121212] px-3 py-2.5 space-y-1">
            <div className="flex items-center gap-2 text-[#f0f0f0] font-medium">
              <FolderGit2 className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
              <span className="truncate">{worktree.name || worktree.branch}</span>
              {worktree.branch && (
                <span className="ml-auto font-mono text-[10.5px] text-[#acacac] truncate">
                  {worktree.branch}
                </span>
              )}
            </div>
            <div className="font-mono text-[10.5px] text-[#737373] truncate" title={worktree.path}>
              {worktree.path}
            </div>
          </div>

          {/* Live uncommitted changes summary */}
          {statusQ.isLoading || removalQ.isLoading ? (
            <div className="flex items-center gap-2 text-[11px] text-[#acacac]">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{t('worktree.checkingChanges', 'Checking uncommitted changes…')}</span>
            </div>
          ) : isDirty ? (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium text-amber-300">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {removalQ.data?.reason || t('worktree.dirtyWarning', 'This worktree has {{count}} uncommitted changes', {
                    count: totalDirty,
                  })}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-200/80">
                {stagedCount > 0 && <span>{stagedCount} staged</span>}
                {unstagedCount > 0 && <span>{unstagedCount} modified</span>}
                {untrackedCount > 0 && <span>{untrackedCount} untracked</span>}
              </div>
              <p className="text-[11px] text-amber-200/70">
                {t(
                  'worktree.dirtyWarningDesc',
                  'Deleting this worktree will permanently remove its folder and any uncommitted changes.',
                )}
              </p>
            </div>
          ) : (
            <p className="text-[11.5px] text-[#acacac] leading-relaxed">
              {t(
                'worktree.cleanDeleteDesc',
                'This worktree has no uncommitted changes. Its folder will be removed and any unmerged commits on its branch are preserved.',
              )}
            </p>
          )}

          {/* Checkboxes */}
          <div className="space-y-2 pt-0.5">
            {(isDirty || force) && (
              <label className="flex items-center gap-2 text-[11.5px] text-[#e5e5e5] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={force}
                  onChange={(e) => setForce(e.target.checked)}
                  className="rounded border-white/20 bg-[#141414] accent-rose-500"
                />
                <span>{t('worktree.forceDeleteLabel', 'Force delete (discard uncommitted changes)')}</span>
              </label>
            )}
            <label className="flex items-center gap-2 text-[11.5px] text-[#acacac] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dontAskClean}
                onChange={(e) => setDontAskClean(e.target.checked)}
                className="rounded border-white/20 bg-[#141414] accent-white"
              />
              <span>{t('worktree.dontAskCleanLabel', "Don't ask again for clean worktrees")}</span>
            </label>
          </div>

          {(error || removalQ.error) && (
            <p role="alert" className="text-[11px] leading-4 text-[#f14c4c] break-words [overflow-wrap:anywhere]">
              {error || removalQ.error?.message}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-white/[0.08] bg-white/[0.02]">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border border-white/[0.09] text-[#d4d4d4] hover:bg-white/[0.06] cursor-pointer disabled:opacity-40"
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={busy || statusQ.isLoading || removalQ.isFetching || removalQ.isError || (isDirty && !force)}
            onClick={() => void executeDelete(force)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium cursor-pointer transition-colors"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {force && isDirty
                ? t('worktree.forceDeleteBtn', 'Force Delete')
                : t('worktree.deleteBtn', 'Delete Worktree')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
