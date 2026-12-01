import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Loader2, Plus, Sparkles, Square } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { loadSettings } from '../../utils/settings';
import { cancelSourceControlGeneration, commitSourceControl, generateSourceControlMessage, setSourceControlState, useSourceControlField } from './sourceControlState';
import { api } from '../../api/client';
import { runSourceControlAction } from './sourceControlState';

export const SourceControlComposer = React.memo(function SourceControlComposer({ cwd, staged, changes, ahead = 0, behind = 0, upstream, hasRemote, detached, onBeforeWorkingTreeChange }: { cwd: string; staged: number; changes: number; ahead?: number; behind?: number; upstream?: string; hasRemote?: boolean; detached?: boolean; onBeforeWorkingTreeChange?: () => void | Promise<void> }) {
  const { t } = useTranslation(); const client = useQueryClient();
  const draft = useSourceControlField(cwd, 'draft'); const busy = useSourceControlField(cwd, 'busy'); const generating = useSourceControlField(cwd, 'generating');
  const [aiEnabled, setAiEnabled] = useState(() => loadSettings().sourceControlAi.enabled);
  const [actions, setActions] = useState(false);
  useEffect(() => { const update = () => setAiEnabled(loadSettings().sourceControlAi.enabled); window.addEventListener('tako:settings-updated', update); return () => window.removeEventListener('tako:settings-updated', update); }, []);
  useEffect(() => () => cancelSourceControlGeneration(cwd), [cwd]);
  const remoteAction = !upstream && hasRemote && !detached ? 'publish' : ahead && behind ? 'sync' : ahead ? 'push' : behind ? 'pull' : undefined;
  const primary = async () => {
    if (staged) { await commitSourceControl(client, cwd); return; }
    if (changes) { await runSourceControlAction(client, cwd, 'stage', () => api.workspaceGitStage(cwd, undefined, true)); return; }
    if (remoteAction) await runSourceControlAction(client, cwd, remoteAction, async () => { if (remoteAction === 'sync' || remoteAction === 'pull') await onBeforeWorkingTreeChange?.(); return api.workspaceGitSync(cwd, remoteAction); });
  };
  return <div className="shrink-0 border-b border-white/[0.06] px-3 py-2">
    <div className="relative">
      <textarea aria-label={t('inspector.commitPlaceholder', 'Commit message')} placeholder={t('inspector.commitPlaceholder', 'Message')} value={draft}
        rows={Math.min(8, Math.max(2, draft.split('\n').length))} disabled={!!busy || generating}
        onChange={event => setSourceControlState(cwd, { draft: event.target.value })}
        onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && staged && draft.trim() && !busy && !generating) { event.preventDefault(); void commitSourceControl(client, cwd); } }}
        className="block min-h-14 w-full resize-none rounded-md border border-white/[0.12] bg-[#1f1f1f]/60 px-2 py-1.5 pr-8 text-xs outline-none focus:border-white/25 disabled:opacity-50" />
      {aiEnabled && <button type="button" disabled={!!busy || (!generating && (!staged || !!draft.trim()))} title={t('inspector.generateCommitMsg', 'Generate commit message with AI')}
        aria-label={generating ? t('inspector.stopGeneratingCommitMsg', 'Stop generating commit message') : t('inspector.generateCommitMsg', 'Generate commit message with AI')}
        onClick={() => generating ? cancelSourceControlGeneration(cwd) : void generateSourceControlMessage(cwd)} className="absolute right-1.5 top-2 rounded p-1 text-[#acacac] hover:bg-white/10 disabled:opacity-35">{generating ? <Square size={13} /> : <Sparkles size={13} />}</button>}
    </div>
    <div className="mt-1 flex">
      <button data-sc-commit type="button" disabled={!!busy || generating || (staged ? !draft.trim() : !changes && !remoteAction)}
        onClick={() => void primary()}
        className="flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-l-md border border-white/[0.12] bg-[#262626] text-[11px] hover:bg-[#333] disabled:opacity-40">
        {busy ? <Loader2 size={13} className="animate-spin" /> : staged ? <Check size={13} /> : <Plus size={13} />}
        {busy === 'commit' ? t('inspector.committing', 'Committing…') : staged ? t('inspector.commitBtn', 'Commit') : changes ? t('inspector.stageAll', 'Stage all changes') : remoteAction === 'publish' ? t('inspector.publishBranch', 'Publish Branch') : remoteAction === 'sync' ? t('inspector.syncChangesShort', 'Sync') : remoteAction === 'push' ? t('inspector.gitPush', 'Push') : remoteAction === 'pull' ? t('inspector.gitPull', 'Pull') : t('inspector.commitBtn', 'Commit')}
      </button>
      <button type="button" aria-label={t('sc.commitActions', 'More commit actions')} aria-expanded={actions} disabled={!!busy || generating} onClick={() => setActions(value => !value)} className="h-7 rounded-r-md border border-l-0 border-white/[0.12] px-2 disabled:opacity-40"><ChevronDown size={12} /></button>
    </div>
    {actions && <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
      <button disabled={!staged || !draft.trim() || !!busy || !hasRemote || !!detached} className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-35" onClick={() => { setActions(false); void commitSourceControl(client, cwd, 'push'); }}>{upstream ? t('inspector.commitAndPush', 'Commit & Push') : t('sc.commitPublish', 'Commit & Publish')}</button>
      {upstream && <button disabled={!staged || !draft.trim() || !!busy || !!detached} className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-35" onClick={() => { setActions(false); void runSourceControlAction(client, cwd, 'commit', async () => { await onBeforeWorkingTreeChange?.(); const result = await api.workspaceGitCommit(cwd, draft.trim(), { after: 'sync' }); setSourceControlState(cwd, state => ({ draft: state.draft === draft ? '' : state.draft })); return result; }); }}>{t('inspector.commitAndSync', 'Commit & Sync')}</button>}
      <button disabled={!changes || !draft.trim() || !!busy} className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-35" onClick={() => { setActions(false); void commitSourceControl(client, cwd, undefined, true); }}>{t('sc.stageCommit', 'Stage all & Commit')}</button>
    </div>}
  </div>;
});
