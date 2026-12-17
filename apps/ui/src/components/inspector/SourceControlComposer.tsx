import {menuTrigger} from '../overlays/RadixOverlays';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownUp,
  ArrowUp,
  Check,
  ChevronDown,
  CloudUpload,
  GitPullRequestArrow,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
} from 'lucide-react';
import { useTranslation } from '../../i18n';
import { loadSettings } from '../../utils/settings';
import { api } from '../../api/client';
import { showConfirm } from '../AppDialog';
import {
  cancelSourceControlGeneration,
  commitSourceControl,
  generateSourceControlMessage,
  runSourceControlAction,
  setSourceControlState,
  useSourceControlField,
} from './sourceControlState';
import {
  isComposerDisabled,
  resolveCommitDropdownItems,
  resolvePrimaryAction,
  type CommitDropdownActionKind,
  type PrimaryActionKind,
} from './sourceControlLogic';
import { ORCA_MENU_ITEM, ORCA_MENU_SEPARATOR, SourceControlMenuPortal } from './SourceControlMenu';

const PRIMARY_ICONS: Partial<Record<PrimaryActionKind, React.ComponentType<{ className?: string }>>> = {
  commit: Check,
  stage: Plus,
  push: ArrowUp,
  sync: ArrowDownUp,
  publish: CloudUpload,
  create_pr: GitPullRequestArrow,
};

export const SourceControlComposer = React.memo(function SourceControlComposer({
  cwd,
  branch,
  staged,
  changes,
  conflicts = 0,
  ahead = 0,
  behind = 0,
  upstream,
  hasRemote = false,
  detached = false,
  canCreatePr = false,
  onCreatePr,
  onBeforeWorkingTreeChange,
}: {
  cwd: string;
  branch?: string;
  staged: number;
  changes: number;
  conflicts?: number;
  ahead?: number;
  behind?: number;
  upstream?: string;
  hasRemote?: boolean;
  detached?: boolean;
  canCreatePr?: boolean;
  onCreatePr?: () => void;
  onBeforeWorkingTreeChange?: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const draft = useSourceControlField(cwd, 'draft');
  const busy = useSourceControlField(cwd, 'busy');
  const generating = useSourceControlField(cwd, 'generating');
  const [aiEnabled, setAiEnabled] = useState(() => loadSettings().sourceControlAi.enabled);
  const [menuOpen, setMenuOpen] = useState(false);
  const chevronBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const update = () => setAiEnabled(loadSettings().sourceControlAi.enabled);
    window.addEventListener('tako:settings-updated', update);
    return () => window.removeEventListener('tako:settings-updated', update);
  }, []);
  useEffect(() => () => cancelSourceControlGeneration(cwd), [cwd]);

  const hasMessage = draft.trim().length > 0;
  const inputs = useMemo(
    () => ({
      staged,
      changes,
      conflicts,
      hasMessage,
      busy,
      generating,
      ahead,
      behind,
      upstream,
      hasRemote,
      detached,
      canCreatePr,
    }),
    [staged, changes, conflicts, hasMessage, busy, generating, ahead, behind, upstream, hasRemote, detached, canCreatePr],
  );
  const primary = useMemo(() => resolvePrimaryAction(inputs), [inputs]);
  const dropdownItems = useMemo(() => resolveCommitDropdownItems(inputs, primary), [inputs, primary]);
  const composerDisabled = isComposerDisabled({ staged, conflicts, busy, generating });

  const runSync = async (action: Parameters<typeof api.workspaceGitSync>[1]) => {
    await runSourceControlAction(client, cwd, action, async () => {
      if (action === 'pull' || action === 'pull_rebase' || action === 'sync') {
        await onBeforeWorkingTreeChange?.();
      }
      return api.workspaceGitSync(cwd, action);
    });
  };

  const executePrimary = async () => {
    if (primary.disabled) return;
    switch (primary.kind) {
      case 'commit':
        await commitSourceControl(client, cwd);
        return;
      case 'stage':
        await runSourceControlAction(client, cwd, 'stage', () => api.workspaceGitStage(cwd, undefined, true));
        return;
      case 'publish':
      case 'sync':
      case 'push':
      case 'pull':
        await runSync(primary.kind);
        return;
      case 'create_pr':
        onCreatePr?.();
        return;
    }
  };

  const executeDropdown = async (kind: CommitDropdownActionKind) => {
    setMenuOpen(false);
    switch (kind) {
      case 'create_pr':
        onCreatePr?.();
        return;
      case 'commit':
        await commitSourceControl(client, cwd);
        return;
      case 'commit_push':
        await commitSourceControl(client, cwd, 'push');
        return;
      case 'commit_sync':
        await runSourceControlAction(client, cwd, 'commit', async () => {
          await onBeforeWorkingTreeChange?.();
          const trimmed = draft.trim();
          const result = await api.workspaceGitCommit(cwd, trimmed, { after: 'sync' });
          setSourceControlState(cwd, state => ({
            draft: state.draft.trim() === trimmed ? '' : state.draft,
            notice: result.warning ? '' : 'commit-and-sync',
          }));
          return result;
        });
        return;
      case 'stage_commit':
        await commitSourceControl(client, cwd, undefined, true);
        return;
      case 'force_push': {
        const ok = await showConfirm({
          title: t('inspector.forcePushTitle', 'Force push with lease?'),
          description: branch,
          danger: true,
        });
        if (ok) await runSync('force_push');
        return;
      }
      case 'push':
      case 'pull':
      case 'pull_rebase':
      case 'sync':
      case 'publish':
      case 'fetch':
        await runSync(kind);
        return;
    }
  };

  const primaryLabel = (() => {
    if (busy === 'commit') return t('inspector.committing', 'Committing…');
    switch (primary.kind) {
      case 'commit':
        return t('inspector.commitBtn', 'Commit');
      case 'stage':
        return t('inspector.stageAll', 'Stage All');
      case 'publish':
        return t('inspector.publishBranch', 'Publish Branch');
      case 'sync':
        return t('inspector.syncChangesShort', 'Sync');
      case 'push':
        return t('inspector.gitPush', 'Push');
      case 'pull':
        return t('inspector.gitPull', 'Pull');
      case 'create_pr':
        return t('inspector.createPr', 'Create PR');
    }
  })();

  const primaryTitle = (() => {
    if (primary.reason) return primary.reason;
    if (primary.kind === 'push' && primary.count) return `Push ${primary.count} commit(s)`;
    if (primary.kind === 'pull' && primary.count) return `Pull ${primary.count} commit(s)`;
    if (primary.kind === 'sync') return `Sync (↓${primary.behind ?? 0} ↑${primary.ahead ?? 0})`;
    return primaryLabel;
  })();

  const dropdownLabel = (kind: CommitDropdownActionKind): string => {
    switch (kind) {
      case 'create_pr':
        return t('inspector.createPr', 'Create PR');
      case 'commit':
        return t('inspector.commitBtn', 'Commit');
      case 'commit_push':
        return upstream ? t('inspector.commitAndPush', 'Commit & Push') : t('sc.commitPublish', 'Commit & Publish');
      case 'commit_sync':
        return t('inspector.commitAndSync', 'Commit & Sync');
      case 'stage_commit':
        return t('sc.stageCommit', 'Stage all & Commit');
      case 'push':
        return t('inspector.gitPush', 'Push');
      case 'pull':
        return t('inspector.gitPull', 'Pull');
      case 'pull_rebase':
        return t('sc.pullRebase', 'Pull with rebase');
      case 'sync':
        return t('inspector.syncChangesShort', 'Sync');
      case 'publish':
        return t('inspector.publishBranch', 'Publish Branch');
      case 'force_push':
        return t('inspector.forcePush', 'Force Push');
      case 'fetch':
        return t('inspector.gitFetch', 'Fetch');
    }
  };

  const showPrimarySpinner = Boolean(busy) && busy === primary.kind;
  const showChevronSpinner = Boolean(busy) && !showPrimarySpinner;
  const PrimaryIcon = PRIMARY_ICONS[primary.kind];

  const generateDisabled = Boolean(busy) || generating || staged === 0 || hasMessage || conflicts > 0;
  const generateTooltip = generating
    ? t('inspector.stopGeneratingCommitMsg', 'Generating commit message. Click to stop.')
    : staged === 0
      ? t('sc.stageToGenerate', 'Stage at least one file to generate a message.')
      : hasMessage
        ? t('sc.clearToRegenerate', 'Clear the message to regenerate.')
        : t('inspector.generateCommitMsg', 'Generate commit message with AI');

  // Exact Orca CommitArea + CommitMessageComposer + CommitActionMenu styling
  return (
    <div className="shrink-0 px-3 pb-2">
      <div className="relative">
        <textarea
          aria-label={t('inspector.commitPlaceholder', 'Commit message')}
          placeholder={t('inspector.commitPlaceholder', 'Message')}
          title={staged === 0 && conflicts === 0 ? t('sc.stageToCommitHint', 'Stage at least one file to commit') : undefined}
          value={draft}
          rows={Math.min(8, Math.max(2, draft.split('\n').length))}
          disabled={composerDisabled}
          onChange={event => setSourceControlState(cwd, { draft: event.target.value })}
          onKeyDown={event => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && staged > 0 && hasMessage && !busy && !generating) {
              event.preventDefault();
              void commitSourceControl(client, cwd);
            }
          }}
          className={`mt-0.5 min-h-14 w-full resize-none appearance-none rounded-md border border-white/[0.15] bg-white/[0.045] px-2 py-1.5 text-xs text-[#f0f0f0] outline-none placeholder:text-[#acacac] focus-visible:border-[#737373] focus-visible:ring-1 focus-visible:ring-[#737373] disabled:cursor-not-allowed disabled:border-white/[0.15] disabled:bg-white/[0.045] disabled:text-[#f0f0f0] ${
            aiEnabled ? 'pr-8' : ''
          }`}
        />
        {aiEnabled &&
          (generating ? (
            <button
              type="button"
              title={generateTooltip}
              aria-label={generateTooltip}
              onClick={() => cancelSourceControlGeneration(cwd)}
              className="group absolute right-1.5 top-1.5 inline-flex size-5 items-center justify-center rounded text-[#acacac] transition-colors hover:bg-[#ff6568]/10 hover:text-[#ff6568]"
            >
              <RefreshCw className="size-3.5 animate-spin group-hover:hidden group-focus-visible:hidden" />
              <Square className="hidden size-3.5 fill-current group-hover:block group-focus-visible:block" />
            </button>
          ) : (
            <button
              type="button"
              aria-disabled={generateDisabled}
              title={generateTooltip}
              aria-label={generateTooltip}
              onClick={event => {
                if (generateDisabled) {
                  event.preventDefault();
                  return;
                }
                void generateSourceControlMessage(cwd);
              }}
              className={`absolute right-1.5 top-1.5 inline-flex size-5 items-center justify-center rounded text-[#acacac] transition-colors hover:bg-[#262626]/60 hover:text-[#f0f0f0] ${
                generateDisabled ? 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-[#acacac]' : ''
              }`}
            >
              <Sparkles className="size-3.5" />
            </button>
          ))}
      </div>

      <div className="mt-1 flex min-w-0 items-stretch">
        <button
          data-sc-commit
          type="button"
          title={primaryTitle}
          disabled={primary.disabled}
          onClick={() => void executePrimary()}
          className="inline-flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md rounded-r-none border border-white/[0.15] bg-white/[0.045] px-3 text-[11px] font-medium text-[#f0f0f0] transition-colors hover:bg-white/[0.08] disabled:pointer-events-none disabled:opacity-50"
        >
          {showPrimarySpinner ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
          ) : PrimaryIcon ? (
            <PrimaryIcon className="size-3.5 shrink-0" />
          ) : null}
          <span className="truncate">{primaryLabel}</span>
        </button>
        <button
          ref={chevronBtnRef}
          type="button"
          title={t('sc.commitActions', 'More commit and remote actions')}
          aria-label={t('sc.commitActions', 'More commit and remote actions')}
          aria-expanded={menuOpen}
          disabled={generating || dropdownItems.length === 0}
          {...menuTrigger(() => setMenuOpen(open => !open))}
          className={`inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-md rounded-l-none border border-l-0 border-white/[0.15] bg-white/[0.045] px-1.5 text-[#f0f0f0] transition-colors hover:bg-white/[0.08] disabled:pointer-events-none disabled:opacity-50 ${
            primary.disabled ? 'opacity-50' : ''
          }`}
        >
          {showChevronSpinner ? <Loader2 className="size-3.5 animate-spin" /> : <ChevronDown className="size-3.5" />}
        </button>
      </div>

      <SourceControlMenuPortal
        anchorRef={chevronBtnRef}
        open={menuOpen && dropdownItems.length > 0}
        align="end"
        className="w-[232px]"
        onClose={() => setMenuOpen(false)}
      >
        {dropdownItems.map(entry =>
          entry.kind === 'separator' ? (
            <div key={entry.id} role="separator" className={ORCA_MENU_SEPARATOR} />
          ) : (
            <button
              key={entry.kind}
              type="button"
              role="menuitem"
              disabled={Boolean(busy)}
              onClick={() => void executeDropdown(entry.kind)}
              className={`${ORCA_MENU_ITEM} min-h-7 ${
                entry.danger ? '!text-[#ff6568] hover:!bg-[#ff6568]/20 focus:!bg-[#ff6568]/20' : ''
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{dropdownLabel(entry.kind)}</span>
              {entry.status && (
                <span className="ml-auto shrink-0 pl-3 text-[11px] whitespace-nowrap tabular-nums text-[#acacac]">
                  {entry.status}
                </span>
              )}
            </button>
          ),
        )}
      </SourceControlMenuPortal>
    </div>
  );
});
