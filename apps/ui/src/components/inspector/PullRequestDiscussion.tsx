import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Loader2, MessageSquare } from 'lucide-react';
import { api } from '../../api/client';
import { useTranslation } from '../../i18n';
import { getErrorMessage } from '../../utils/errors';
import { MarkdownPreviewSurface } from '../editor/MarkdownPreviewSurface';
import { useInspectorActive } from './InspectorActivity';

export function PullRequestDiscussion({ cwd, number, canComment }: {cwd: string; number: number; canComment: boolean}) {
  const { t } = useTranslation();
  const active = useInspectorActive();
  const [expanded, setExpanded] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const discussion = useQuery({queryKey:['workspace-pr-discussion',cwd,number],queryFn:()=>api.workspacePRComments(cwd,number),enabled:active && expanded,staleTime:30_000,refetchInterval:active && expanded ? 60_000 : false,refetchIntervalInBackground:false});
  const entries = [...(discussion.data?.comments || []),...(discussion.data?.reviews || []).filter(review=>review.body?.trim())].sort((a,b)=>new Date(a.createdAt || a.submittedAt || '').getTime()-new Date(b.createdAt || b.submittedAt || '').getTime());
  return <section className="border-t border-white/[0.07]">
    <button type="button" aria-expanded={expanded} aria-label={t('inspector.toggleDiscussion','Toggle conversation')} className="flex min-h-8 w-full items-center gap-2 px-3 text-left text-[11px] text-[#acacac] hover:bg-white/[0.04]" onClick={()=>setExpanded(value=>!value)}>{expanded ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}<MessageSquare size={12}/><span className="flex-1">{t('inspector.conversation','Conversation')}</span>{discussion.data && <span>{entries.length}</span>}</button>
    {expanded && <div>
      {discussion.isLoading && <div role="status" className="flex items-center gap-2 px-3 py-2 text-xs text-[#acacac]"><Loader2 size={12} className="animate-spin"/>{t('common.loading','Loading...')}</div>}
      {discussion.isError && <div role="alert" className="px-3 py-2 text-xs text-[#acacac]">{getErrorMessage(discussion.error)} <button className="underline" onClick={()=>void discussion.refetch()}>{t('common.retry','Retry')}</button></div>}
      {entries.map(entry=><article key={entry.id} className="border-t border-white/[0.05] px-3 py-2"><div className="mb-1 flex items-center gap-2 text-[11px]"><a href={entry.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium hover:underline">{entry.author?.login || t('inspector.deletedUser','Deleted user')}</a>{entry.state && <span className="text-[9px] text-[#737373]">{entry.state.replaceAll('_',' ').toLowerCase()}</span>}</div><div className="text-xs break-words"><MarkdownPreviewSurface content={entry.body} compact /></div></article>)}
      {discussion.isSuccess && !entries.length && <p className="px-3 py-2 text-xs text-[#737373]">{t('inspector.noDiscussion','No conversation comments yet.')}</p>}
      {canComment && <form className="space-y-2 p-3" onSubmit={async event=>{event.preventDefault();if(sending || !draft.trim())return;setSending(true);setError('');try{await api.workspacePRCommentCreate({cwd,number,body:draft.trim()});setDraft('');await discussion.refetch();}catch(reason){setError(getErrorMessage(reason));}finally{setSending(false);}}}>
        <textarea aria-label={t('inspector.prComment','Pull request comment')} placeholder={t('inspector.writeComment','Write a comment...')} value={draft} maxLength={65536} disabled={sending} onChange={event=>setDraft(event.target.value)} rows={3} className="w-full resize-y rounded-md border border-white/10 bg-[#262626] px-2 py-1.5 text-xs outline-none focus:border-white/25"/>
        {error && <p role="alert" className="text-xs text-rose-400">{error}</p>}
        <div className="flex justify-end"><button type="submit" disabled={sending || !draft.trim()} className="rounded-md bg-white/[0.08] px-3 py-1.5 text-xs disabled:opacity-40">{sending ? t('inspector.posting','Posting...') : t('inspector.postComment','Comment')}</button></div>
      </form>}
    </div>}
  </section>;
}
