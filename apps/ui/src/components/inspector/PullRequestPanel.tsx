import { useInspectorActive } from './InspectorActivity';
import {useDocumentVisible} from '../../hooks/useDocumentVisible';
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { TakoTooltip } from '../TakoTooltip';
import { showConfirm } from '../AppDialog';
import { useTranslation } from '../../i18n';
import { checkState } from '../../utils/checkStatus';
import { PullRequestDiscussion } from './PullRequestDiscussion';
import { getErrorMessage } from '../../utils/errors';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CloudUpload,
  ExternalLink,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequestArrow,
  Loader2,
  RefreshCw,
  Sparkles,
  XCircle,
} from 'lucide-react';

export const PullRequestPanel: React.FC<{ cwd?: string; onFixChecks?: (prompt: string) => void }> = ({ cwd, onFixChecks }) => {
  const { t } = useTranslation();
  const visible=useDocumentVisible();
  const active = useInspectorActive();
  const qc = useQueryClient();
  const prQ = useQuery({
    queryKey: ['workspace-pr', cwd],
    queryFn: () => api.workspacePR(cwd),
    enabled: !!cwd && visible && active,
    staleTime:15_000,refetchOnWindowFocus:true,refetchIntervalInBackground:false,
    refetchInterval: active ? 15000 : false,
  });

  useEffect(() => {
    if (active && visible && cwd) void qc.refetchQueries({queryKey:['workspace-pr',cwd],exact:true,type:'active',stale:true},{cancelRefetch:false});
  }, [active, visible, cwd, qc]);
  const data = prQ.data;
  const [prTitle, setPrTitle] = useState('');
  const [checksExpanded, setChecksExpanded] = useState(true);
  const [prBody, setPrBody] = useState('');
  const [prDraft, setPrDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const defaultPrTitle = useMemo(() => {
    if (data?.recent_commits?.[0]?.subject) return data.recent_commits[0].subject;
    if (data?.branch) {
      return data.branch
        .replace(/^(feat|fix|chore|refactor|docs|test)[/-]/i, '')
        .replace(/[-_/]+/g, ' ')
        .trim();
    }
    return '';
  }, [data?.recent_commits, data?.branch]);

  const effectiveTitle = prTitle || defaultPrTitle;

  const handleCreatePR = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cwd || !effectiveTitle.trim()) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await api.workspacePRCreate({
        cwd,
        title: effectiveTitle.trim(),
        body: prBody.trim(),
        base: data?.default_branch,
        draft: prDraft,
      });
      setPrTitle('');
      setPrBody('');
      setActionSuccess(t('inspector.prCreatedSuccess', 'Pull request created'));
      await prQ.refetch();
      qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleMergePR = async () => {
    if (!cwd || !data?.pr) return;
    const ok = await showConfirm({
      title: t('inspector.mergePrConfirmTitle', 'Squash & Merge Pull Request #{{num}}?', { num: data.pr.number }),
      description: data.pr.title,
      confirmLabel: t('inspector.mergePrBtn', 'Squash & Merge'),
    });
    if (!ok) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await api.workspacePRMerge(cwd, 'squash');
      setActionSuccess(t('inspector.prMergedSuccess', 'Pull request merged.'));
      await prQ.refetch();
      qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublishBranch = async () => {
    if (!cwd) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await api.workspaceGitSync(cwd, 'publish');
      await prQ.refetch();
      qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!cwd) {
    return (
      <div className="flex flex-col h-full bg-[#171717] select-none px-4 pt-6">
        <div className="text-[13px] font-semibold text-[#f0f0f0]">
          {t('inspector.prNoWorkspaceTitle', 'No workspace selected')}
        </div>
        <div className="mt-1.5 text-[12px] leading-[1.45] text-[#acacac]">
          {t('inspector.prNoWorkspaceDesc', 'Select a Git workspace to view pull requests and CI checks.')}
        </div>
      </div>
    );
  }

  if (prQ.isLoading && !data) {
    return (
      <div className="flex flex-col h-full bg-[#171717] select-none items-center justify-center gap-2 text-[#acacac] text-xs">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{t('inspector.loadingChecks', 'Checking pull request status...')}</span>
      </div>
    );
  }

  if (prQ.isError && !data) return <div role="alert" className="p-4 text-xs text-[#acacac] space-y-2"><p>{getErrorMessage(prQ.error)}</p><button className="underline" onClick={() => void prQ.refetch()}>{t('common.retry', 'Retry')}</button></div>;

  if (data && !data.is_git) {
    return (
      <div className="flex flex-col h-full bg-[#171717] select-none px-4 pt-6">
        <div className="text-[13px] font-semibold text-[#f0f0f0]">
          {t('inspector.prNotGitTitle', 'Not a Git repository')}
        </div>
        <div className="mt-1.5 text-[12px] leading-[1.45] text-[#acacac]">
          {t('inspector.prNotGitDesc', 'Initialize a Git repository to create pull requests and track CI checks.')}
        </div>
      </div>
    );
  }

  if (data?.is_default_branch) {
    return (
      <div className="flex flex-col h-full bg-[#171717] select-none px-4 pt-6">
        <div className="text-[13px] font-semibold text-[#f0f0f0]">
          {t('inspector.onDefaultBranchTitle', 'On the default branch')}
        </div>
        <div className="mt-1.5 text-[12px] leading-[1.45] text-[#acacac]">
          {t(
            'inspector.onDefaultBranchDesc',
            'Switch to a feature branch before creating a pull request.',
          )}
        </div>
      </div>
    );
  }

  const pr = data?.pr;
  const checks = pr?.checks ?? [];
  const passedChecks = checks.filter(c => checkState(c) === 'success').length;
  const failedChecks = checks.filter(c => checkState(c) === 'failure').length;
  const pendingChecks = checks.filter(c => checkState(c) === 'pending').length;
  const cancelledChecks = checks.filter(c => checkState(c) === 'cancelled').length;


  const prStateBadge = (state: string, isDraft: boolean) => {
    if (isDraft) return 'bg-white/[0.08] text-[#acacac] border-white/[0.1]';
    if (state === 'MERGED') return 'bg-purple-500/15 text-purple-300 border-purple-500/25';
    if (state === 'CLOSED') return 'bg-rose-500/15 text-rose-300 border-rose-500/25';
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25';
  };

  return (
    <div className="checks-panel flex flex-col h-full bg-[#171717] select-none">
      {/* Header */}
      <div className="px-3 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#f0f0f0]">
            <GitPullRequestArrow className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
            <span className="truncate">{pr ? `PR #${pr.number}` : t('inspector.pullRequest', 'Pull Request')}</span>
          </div>
          {data?.branch && (
            <div className="text-[10.5px] text-[#737373] truncate font-mono mt-0.5">
              {data.branch} → {data.default_branch}
            </div>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {(pr?.url || data?.compare_url) && (
            <TakoTooltip content={t('inspector.openOnGitHub', 'Open on GitHub')}>
              <a
                href={pr?.url || data?.compare_url}
                target="_blank"
                rel="noreferrer"
                className="p-1.5 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </TakoTooltip>
          )}
          <TakoTooltip content={t('common.refresh', 'Refresh')}>
            <button
              type="button"
              aria-label={t('inspector.refreshChecks', 'Refresh checks')}
              onClick={() => prQ.refetch()}
              className="p-1.5 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${prQ.isFetching ? 'animate-spin text-[#f0f0f0]' : ''}`} />
            </button>
          </TakoTooltip>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {actionError && (
          <div className="px-2.5 py-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-rose-300 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="break-words">{actionError}</span>
          </div>
        )}
        {actionSuccess && (
          <div className="px-2.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11.5px] text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {pr ? (
          <>
            {/* Active PR Summary Card */}
            <div className="px-3 py-3 border-b border-white/[0.07] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide border ${prStateBadge(
                    pr.state,
                    pr.is_draft,
                  )}`}
                >
                  {pr.is_draft ? 'Draft' : pr.state}
                </span>
                <span className="text-[11px] font-mono text-[#acacac]">
                  <span className="text-emerald-400">+{pr.additions}</span>{' '}
                  <span className="text-rose-400">-{pr.deletions}</span>
                  {pr.changed_files > 0 && ` · ${pr.changed_files}f`}
                </span>
              </div>
              <a
                href={pr.url}
                target="_blank"
                rel="noreferrer"
                className="block text-[12.5px] font-semibold text-[#f0f0f0] hover:underline leading-snug"
              >
                {pr.title}
              </a>
              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                {pr.review_decision === 'APPROVED' && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                    Approved
                  </span>
                )}
                {pr.review_decision === 'CHANGES_REQUESTED' && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                    Changes requested
                  </span>
                )}
                {pr.review_decision === 'REVIEW_REQUIRED' && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20">
                    Review required
                  </span>
                )}
                {pr.mergeable === 'CONFLICTING' && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                    Merge conflicts
                  </span>
                )}
              </div>
            </div>

            {/* CI Checks List */}
            <div>
              <button type="button" aria-expanded={checksExpanded} aria-label={t('inspector.toggleChecks', 'Toggle checks')} onClick={() => setChecksExpanded(value => !value)} className="flex w-full items-center gap-2 border-b border-white/[0.07] px-3 py-2 text-[10px] text-[#acacac] hover:bg-white/[0.04]">
                {checksExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span className="flex-1 text-left">{t('inspector.ciChecks', 'Checks')} ({checks.length})</span>
                {checks.length > 0 && (
                  <span className="font-mono text-[10px] normal-case">
                    {failedChecks > 0
                      ? `${failedChecks} failed`
                      : pendingChecks > 0
                        ? `${pendingChecks} running`
                        : cancelledChecks > 0 ? `${cancelledChecks} cancelled` : `${passedChecks} passed`}
                  </span>
                )}
              </button>
              {checksExpanded && (checks.length === 0 ? (
                <div className="text-[11.5px] text-[#737373] px-2.5 py-2 rounded-lg bg-[#141414] border border-white/[0.06]">
                  {t('inspector.noCiChecks', 'No CI checks reported for this pull request.')}
                </div>
              ) : (
                <div className="space-y-1">
                  {checks.map((chk, idx) => {
                    const state = checkState(chk);
                    const isPass = state === 'success';
                    const isFail = state === 'failure';
                    const rowContent = (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-white/[0.04] transition-colors">
                        <div className="flex items-center gap-2 min-w-0">
                          {isPass ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          ) : isFail ? (
                            <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          ) : state === 'pending' ? (
                            <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
                          ) : <CircleDashed className="w-3.5 h-3.5 text-[#737373] shrink-0" />}
                          <div className="min-w-0">
                            <div className="text-xs text-[#e5e5e5] truncate">{chk.name}</div>
                            <span className="text-[10px] text-[#737373]">{state === 'neutral' ? chk.conclusion.toLowerCase() || 'completed' : state}</span>
                            {chk.workflow && (
                              <div className="text-[10px] text-[#737373] truncate">{chk.workflow}</div>
                            )}
                          </div>
                        </div>
                        {chk.details_url && <ExternalLink className="w-3 h-3 text-[#737373] shrink-0" />}
                      </div>
                    );
                    return chk.details_url ? (
                      <a key={`${chk.name}-${idx}`} href={chk.details_url} target="_blank" rel="noreferrer" className="block">
                        {rowContent}
                      </a>
                    ) : (
                      <div key={`${chk.name}-${idx}`}>{rowContent}</div>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* PR Actions */}
            {onFixChecks && failedChecks > 0 && <button type="button" className="mx-3 my-2 flex items-center gap-2 rounded-md bg-white/[0.08] px-3 py-1.5 text-xs" onClick={() => onFixChecks(`Investigate and fix failing checks for pull request #${pr.number}: ${pr.url}\n${checks.filter(check => checkState(check) === 'failure').map(check => `${check.name}: ${check.details_url || check.conclusion}`).join('\n')}\nInspect the failure output, fix the cause, and run relevant checks. Do not merge or push without my instruction.`)}><Sparkles size={13}/>{t('inspector.fixChecksWithAI','Fix checks with AI')}</button>}
            <PullRequestDiscussion key={`${cwd}:${pr.number}`} cwd={cwd} number={pr.number} canComment={Boolean(data?.gh_authenticated)} />
            {pr.state === 'OPEN' && !pr.is_draft && (
              <div className="p-3 border-t border-white/[0.07] flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={submitting || pr.mergeable === 'CONFLICTING'}
                  onClick={handleMergePR}
                  className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] disabled:opacity-45 text-xs font-semibold cursor-pointer transition-colors"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Merging...' : t('inspector.mergePrBtn', 'Squash & Merge')}</span>
                </button>
              </div>
            )}
          </>
        ) : (
          /* Feature branch with NO Pull Request yet */
          <div className="p-3 space-y-3">
            <div className="p-2.5 rounded-lg bg-[#141414] border border-white/[0.06] space-y-1">
              <div className="text-xs font-medium text-[#e5e5e5]">
                {t('inspector.noPrYet', 'No pull request for this branch yet')}
              </div>
              <div className="text-[11px] text-[#acacac]">
                {data && data.ahead_of_default > 0
                  ? `${data.ahead_of_default} commit${data.ahead_of_default === 1 ? '' : 's'} ahead of ${data.default_branch}`
                  : `Up to date with ${data?.default_branch ?? 'main'}`}
                {data && data.dirty_count > 0 ? ` · ${data.dirty_count} uncommitted` : ''}
              </div>
            </div>

            {data?.gh_installed && data.gh_authenticated ? (
              <form onSubmit={handleCreatePR} className="space-y-2">
                <div>
                  <label className="block text-[10.5px] font-medium text-[#acacac] mb-1">
                    {t('inspector.prTitleLabel', 'Title')}
                  </label>
                  <input
                    type="text"
                    value={effectiveTitle}
                    onChange={(e) => setPrTitle(e.target.value)}
                    placeholder="Pull request title..."
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#141414] border border-white/[0.1] focus:border-white/[0.25] outline-none text-xs text-[#f0f0f0] placeholder:text-[#63636a]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-medium text-[#acacac] mb-1">
                    {t('inspector.prBodyLabel', 'Description')}
                  </label>
                  <textarea
                    rows={4}
                    value={prBody}
                    onChange={(e) => setPrBody(e.target.value)}
                    placeholder="Summary of changes..."
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#141414] border border-white/[0.1] focus:border-white/[0.25] outline-none text-xs text-[#f0f0f0] placeholder:text-[#63636a] resize-y"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-[#acacac] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prDraft}
                    onChange={(e) => setPrDraft(e.target.checked)}
                    className="rounded border-white/20 bg-[#141414]"
                  />
                  <span>{t('inspector.prDraftLabel', 'Create as draft pull request')}</span>
                </label>
                <button
                  type="submit"
                  disabled={submitting || !effectiveTitle.trim()}
                  className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] disabled:opacity-45 text-xs font-semibold cursor-pointer transition-colors"
                >
                  <GitPullRequestArrow className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Creating...' : t('inspector.createPrBtn', 'Create Pull Request')}</span>
                </button>
              </form>
            ) : (
              <div className="space-y-2">
                {!data?.upstream && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handlePublishBranch}
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.13] border border-white/[0.1] text-[#f0f0f0] disabled:opacity-45 text-xs font-medium cursor-pointer transition-colors"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Publishing...' : t('inspector.publishBranch', 'Publish Branch')}</span>
                  </button>
                )}
                {data?.compare_url && (
                  <a
                    href={data.compare_url}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#141414] text-xs font-semibold cursor-pointer transition-colors"
                  >
                    <GitPullRequestArrow className="w-3.5 h-3.5" />
                    <span>{t('inspector.createPrOnGitHub', 'Create Pull Request on GitHub')}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <div className="text-[11px] leading-relaxed text-[#737373] px-0.5">
                  {data?.gh_error
                    ? data.gh_error
                    : t(
                        'inspector.ghCliHint',
                        'Install GitHub CLI (gh) and run "gh auth login" to view live CI checks and merge pull requests inside Tako.',
                      )}
                </div>
              </div>
            )}

            {/* Branch Commits Preview */}
            {data && data.recent_commits.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#acacac]">
                  {t('inspector.branchCommits', 'Commits on branch')} ({data.recent_commits.length})
                </div>
                <div className="space-y-1">
                  {data.recent_commits.map((c) => (
                    <div
                      key={c.hash}
                      className="px-2.5 py-1.5 rounded-lg bg-[#141414] border border-white/[0.06] space-y-0.5"
                    >
                      <div className="flex items-center gap-1.5 text-xs text-[#e5e5e5]">
                        <GitCommitHorizontal className="w-3.5 h-3.5 text-[#737373] shrink-0" />
                        <span className="truncate font-medium">{c.subject}</span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[#737373] pl-5 font-mono">
                        <span>{c.hash}</span>
                        <span>{c.rel_time}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
