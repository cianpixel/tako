import React, { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, GitBranch, GitCommitHorizontal, Loader2, Search } from 'lucide-react';
import { api, type GitBranchEntry } from '../../api/client';
import { useTranslation } from '../../i18n';
import { copyTextToClipboard } from '../../utils/clipboard';
import { formatRelativeAge } from './sourceControlLogic';
import { ORCA_MENU_ITEM, SourceControlMenuPortal } from './SourceControlMenu';

export function SourceControlBranchPicker({
  cwd,
  branch,
  detached,
  disabled,
  onCheckout,
  onOpenWorktree,
}: {
  cwd: string;
  branch?: string;
  detached?: boolean;
  disabled: boolean;
  onCheckout: (name: string, create?: boolean, remote?: boolean) => void;
  onOpenWorktree?: (worktreePath: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const branchesQ = useQuery({
    queryKey: ['workspace-git-branches', cwd],
    queryFn: () => api.workspaceGitBranches(cwd),
    enabled: open,
    staleTime: 0,
  });

  const trimmed = query.trim();
  const lowered = trimmed.toLowerCase();
  const branches = branchesQ.data?.branches ?? [];
  const filtered = useMemo(
    () => branches.filter(b => !lowered || b.name.toLowerCase().includes(lowered)),
    [branches, lowered],
  );
  const exactMatch = useMemo(
    () => Boolean(trimmed) && branches.some(b => !b.remote && b.name.toLowerCase() === lowered),
    [branches, trimmed, lowered],
  );

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!branch) return;
    void copyTextToClipboard(branch).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };

  const handleSelectBranch = (b: GitBranchEntry) => {
    if (b.current) return;
    if (b.worktree_path) {
      if (onOpenWorktree) {
        setOpen(false);
        onOpenWorktree(b.worktree_path);
      }
      return;
    }
    setOpen(false);
    onCheckout(b.name, false, Boolean(b.remote));
  };

  const handleCreate = () => {
    if (!trimmed) return;
    setOpen(false);
    onCheckout(trimmed, true, false);
  };

  const shortWorktreeLabel = (wtPath: string) => wtPath.split(/[\\/]/).filter(Boolean).pop() || wtPath;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={t('sc.switchBranch', 'Switch branch')}
        aria-expanded={open}
        onClick={() => {
          setOpen(v => !v);
          setQuery('');
        }}
        className={`flex min-w-0 max-w-full items-center gap-1 rounded-sm outline-none transition-colors disabled:opacity-50 ${
          detached
            ? 'text-[10px] leading-none font-medium text-[#e2c08d]'
            : 'font-mono text-[10.5px] font-medium text-[#f0f0f0]'
        }`}
      >
        {detached ? (
          <GitCommitHorizontal className="size-2.5 shrink-0" />
        ) : (
          <GitBranch className="size-3 shrink-0" />
        )}
        <span className="min-w-0 truncate">{branch || '…'}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>

      <SourceControlMenuPortal
        anchorRef={triggerRef}
        open={open}
        align="start"
        className="w-80 !p-0"
        onClose={() => setOpen(false)}
      >
        <div className="flex h-9 items-center gap-2 border-b border-white/[0.09] px-3">
          <Search className="size-4 shrink-0 text-[#acacac]" />
          <input
            autoFocus
            aria-label={t('inspector.searchBranches', 'Search branches')}
            placeholder={t('inspector.searchBranches', 'Search branches')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && trimmed && !exactMatch && filtered.length === 0) {
                e.preventDefault();
                handleCreate();
              }
            }}
            className="h-full w-full bg-transparent text-[13px] text-[#f0f0f0] outline-none placeholder:text-[#acacac]"
          />
        </div>

        <div className="max-h-72 overflow-y-auto p-[6px]">
          {branchesQ.isFetching && branches.length === 0 && (
            <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-[#acacac]">
              <Loader2 className="size-3.5 animate-spin" />
              {t('sc.loadingBranches', 'Loading branches…')}
            </div>
          )}

          {branchesQ.isError && (
            <div role="alert" className="px-2.5 py-2 text-xs text-[#ff6568]">
              {branchesQ.error.message}
              <button type="button" className="ml-2 underline" onClick={() => void branchesQ.refetch()}>
                {t('explorer.retry', 'Retry')}
              </button>
            </div>
          )}

          {trimmed && !exactMatch && (
            <button type="button" disabled={disabled} onClick={handleCreate} className={ORCA_MENU_ITEM}>
              <span className="min-w-0 flex-1 truncate">
                {t('sc.createBranchFrom', 'Create branch {{name}} from {{branch}}', {
                  name: trimmed,
                  branch: branch || 'HEAD',
                })}
              </span>
            </button>
          )}

          {filtered.map(b => {
            const occupied = Boolean(b.worktree_path);
            const age = formatRelativeAge(b.committed_at);
            return (
              <button
                key={`${b.remote ? 'r' : 'l'}:${b.name}`}
                type="button"
                disabled={disabled || (occupied && !onOpenWorktree)}
                onClick={() => handleSelectBranch(b)}
                title={occupied ? `Checked out in ${b.worktree_path}` : b.name}
                className={`${ORCA_MENU_ITEM} ${b.current ? 'bg-[#404040]' : ''}`}
              >
                <span className="min-w-0 flex-1 truncate">{b.name}</span>
                {b.current ? (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span
                      role="button"
                      tabIndex={0}
                      title={copied ? t('common.copied', 'Copied') : t('sc.copyBranch', 'Copy branch name')}
                      aria-label={t('sc.copyBranch', 'Copy branch name')}
                      onClick={handleCopy}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleCopy(e as unknown as React.MouseEvent);
                        }
                      }}
                      className="inline-flex size-5 items-center justify-center rounded-md text-[#acacac] hover:bg-white/[0.14] hover:text-[#f0f0f0]"
                    >
                      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                    </span>
                    <Check className="size-3 text-[#f0f0f0]" />
                  </span>
                ) : occupied ? (
                  <span className="shrink-0 text-xs text-[#acacac]">
                    {onOpenWorktree ? t('sc.openWorkspace', 'Open workspace') : `Checked out in ${shortWorktreeLabel(b.worktree_path!)}`}
                  </span>
                ) : b.remote ? (
                  <span className="shrink-0 text-xs text-[#acacac]">remote</span>
                ) : age ? (
                  <span className="shrink-0 text-xs tabular-nums text-[#acacac]">{age}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </SourceControlMenuPortal>
    </>
  );
}
