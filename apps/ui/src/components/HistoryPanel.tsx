import React, { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, LogEntry, SessionSummary } from '../api/client';
import { ProviderIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';
import { AlertCircle, FileText, Play, RefreshCw, Search, X } from 'lucide-react';

interface HistoryPanelProps {
  activeProjectId?: string;
  activeWorktreePath?: string;
  onRequestResume: (sessionId: string) => void;
}

const VirtualLogViewerModal: React.FC<{
  sessionId: string;
  onClose: () => void;
}> = ({ sessionId, onClose }) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ['session-log', sessionId],
    queryFn: () => api.getSessionLog(sessionId),
  });
  const items: LogEntry[] = data?.items ?? [];

  const rowVirtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 96,
    overscan: 6,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center orca-backdrop p-3 md:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl h-[84vh] flex flex-col rounded-[10px] orca-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.07] shrink-0">
          <span className="text-sm font-medium text-[#f0f0f0]">
            {t('history.sessionLogTitle', 'Session Log')}{' '}
            <span className="text-xs text-[#737373] font-normal">
              {t('history.entriesCount', '({{count}} entries)', { count: items.length })}
            </span>
          </span>
          <button onClick={onClose} className="p-1 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-3 md:p-4 text-xs">
          {isLoading && (
            <div className="text-[#8a8a90] text-center py-6">
              {t('history.readingJsonl', 'Reading native JSONL log...')}
            </div>
          )}
          {!isLoading && items.length > 0 && (
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const entry = items[vRow.index];
                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vRow.start}px)`,
                      paddingBottom: '10px',
                    }}
                  >
                    <div
                      className={`rounded-lg p-3 border ${
                        entry.kind === 'user'
                          ? 'bg-white/[0.05] border-white/[0.1]'
                          : entry.kind === 'assistant'
                            ? 'bg-[#101012] border-white/[0.06]'
                            : 'bg-[#0c0c0e] border-white/[0.04] font-mono text-[11px] text-[#8a8a90]'
                      }`}
                    >
                      <div className="text-[10px] uppercase tracking-wider text-[#737373] mb-1">
                        {entry.kind} {entry.tool_name ? `(${entry.tool_name})` : ''}
                      </div>
                      <pre className="whitespace-pre-wrap break-words font-sans text-[#e5e5e5]">{entry.text}</pre>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const HistoryPanel: React.FC<HistoryPanelProps> = ({
  activeProjectId,
  activeWorktreePath,
  onRequestResume,
}) => {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const [scope, setScope] = useState<'workspace' | 'project' | 'all'>('workspace');
  const [providerFilter, setProviderFilter] = useState<'' | 'codex' | 'antigravity'>('');
  const [search, setSearch] = useState('');
  const [logSessionId, setLogSessionId] = useState<string | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  const projectFilter = scope === 'all' ? undefined : activeProjectId;
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['sessions', projectFilter, providerFilter, search],
    queryFn: () =>
      api.listSessions({
        project_id: projectFilter,
        provider: providerFilter || undefined,
        q: search.trim() || undefined,
      }),
  });

  const rawSessions: SessionSummary[] = data?.items ?? [];
  const sessions: SessionSummary[] =
    scope === 'workspace' && activeWorktreePath
      ? rawSessions.filter(
          (s) =>
            !s.raw_cwd ||
            s.raw_cwd.replace(/[\\/]+$/, '').toLowerCase() ===
              activeWorktreePath.replace(/[\\/]+$/, '').toLowerCase(),
        )
      : rawSessions;

  const rowVirtualizer = useVirtualizer({
    count: sessions.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 114,
    overscan: 8,
  });

  const handleRescan = async () => {
    await api.rescanHistory();
    await qc.invalidateQueries({ queryKey: ['sessions'] });
    refetch();
  };

  return (
    <div className="flex flex-col h-full bg-[#141416] select-none">
      {/* Header Controls (Orca Agent Session History style) */}
      <div className="p-2.5 border-b border-white/[0.06] space-y-2 shrink-0">
        <div className="flex items-center justify-between px-0.5">
          <div>
            <div className="text-xs font-medium text-[#f0f0f0]">
              {t('history.panelTitle', 'Agent Session History')}
            </div>
            <div className="text-[10px] text-[#737373]">
              {t('history.panelSubtitle', 'Indexed history')}
            </div>
          </div>
          <button
            onClick={handleRescan}
            title={t('history.refreshTooltip', 'Refresh indexed history')}
            className="p-1 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin text-[#f0f0f0]' : ''}`} />
          </button>
        </div>

        {/* Orca-style 3-tab Scope Segmented Control: Workspace | Project | All */}
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#0e0e10] border border-white/[0.07] text-[11px]">
          {(
            [
              { id: 'workspace', label: t('history.scopeWorkspace', 'Workspace') },
              { id: 'project', label: t('history.scopeProject', 'Project') },
              { id: 'all', label: t('history.scopeAll', 'All') },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setScope(tab.id)}
              className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                scope === tab.id ? 'bg-[#252529] text-[#f0f0f0]' : 'text-[#8a8a90] hover:text-[#d4d4d4]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#737373] absolute left-2.5 top-2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('history.searchPlaceholder', 'Search sessions...')}
            className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-[#1c1c1f] border border-white/[0.07] text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/[0.18]"
          />
        </div>

        <div className="flex items-center justify-between text-[10px] text-[#737373] px-0.5">
          <span>
            {sessions.length} session{sessions.length === 1 ? '' : 's'}
          </span>
          <div className="flex gap-1">
            {(
              [
                { id: '', label: t('history.scopeAll', 'All') },
                { id: 'codex', label: 'Codex' },
                { id: 'antigravity', label: 'AGY' },
              ] as const
            ).map((pf) => (
              <button
                key={pf.id}
                onClick={() => setProviderFilter(pf.id)}
                className={`px-1.5 py-0.5 rounded transition-colors cursor-pointer ${
                  providerFilter === pf.id
                    ? 'bg-white/[0.1] text-[#f0f0f0] font-medium'
                    : 'text-[#737373] hover:text-[#c4c4c4]'
                }`}
              >
                {pf.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Virtualized History List */}
      <div ref={listScrollRef} className="flex-1 min-h-0 overflow-y-auto p-2">
        {isLoading && (
          <div className="text-xs text-[#737373] text-center py-6">
            {t('history.loading', 'Loading session history...')}
          </div>
        )}
        {!isLoading && sessions.length === 0 && (
          <div className="text-xs text-[#737373] text-center py-8 px-3">
            {t('history.empty', 'No sessions found in this scope.')}
          </div>
        )}
        {!isLoading && sessions.length > 0 && (
          <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const sess = sessions[vRow.index];
              const mismatch = sess.account_matches_workspace_default === false;
              return (
                <div
                  key={vRow.key}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${vRow.start}px)`,
                    paddingBottom: '6px',
                  }}
                >
                  <div className="group rounded-lg border border-white/[0.06] bg-[#1a1a1d]/70 hover:bg-[#202024] hover:border-white/[0.11] p-2.5 space-y-1.5 transition-colors">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-medium text-[#f0f0f0] line-clamp-1 leading-snug">{sess.title}</div>
                    </div>

                    {sess.first_prompt && (
                      <p className="text-[11px] text-[#8a8a90] line-clamp-2 leading-relaxed">{sess.first_prompt}</p>
                    )}

                    <div className="flex items-center justify-between pt-1 text-[10px] text-[#737373]">
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        <ProviderIcon provider={sess.provider} className="w-3 h-3 text-[#d4d4d8]" />
                        <span className="uppercase font-mono text-[#9e9e9e]">{sess.provider}</span>
                        <span>·</span>
                        <span>{sess.turn_count} msg</span>
                        {sess.last_account && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 text-[#a3a3a3] truncate">
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  sess.last_account.status === 'ready' ? 'bg-emerald-400' : 'bg-amber-400'
                                }`}
                              />
                              {sess.last_account.display_name}
                            </span>
                          </>
                        )}
                        {mismatch && (
                          <span
                            title={t(
                              'history.mismatchTooltip',
                              'Last used account differs from the Project default account',
                            )}
                            className="inline-flex items-center gap-0.5 text-amber-400/90"
                          >
                            <AlertCircle className="w-2.5 h-2.5" />
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => setLogSessionId(sess.id)}
                          className="px-2 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.1] text-[#c4c4c4] hover:text-white flex items-center gap-1 cursor-pointer"
                        >
                          <FileText className="w-2.5 h-2.5" /> {t('history.logBtn', 'Log')}
                        </button>
                        <button
                          onClick={() => onRequestResume(sess.id)}
                          disabled={sess.availability === 'source_missing'}
                          className="px-2 py-0.5 rounded bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#141414] font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-2.5 h-2.5" /> {t('history.resumeBtn', 'Resume')}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {logSessionId && <VirtualLogViewerModal sessionId={logSessionId} onClose={() => setLogSessionId(null)} />}
    </div>
  );
};
