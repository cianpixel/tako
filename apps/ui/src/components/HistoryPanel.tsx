import React, { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, LogEntry, SessionSummary } from '../api/client';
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 md:p-4">
      <div className="w-full max-w-3xl h-[84vh] flex flex-col rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 shrink-0">
          <span className="text-sm font-semibold text-zinc-100">
            Native Session Log (Read-only · {items.length} entries)
          </span>
          <button onClick={onClose} className="text-zinc-400 hover:text-zinc-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-3 md:p-4 text-xs">
          {isLoading && <div className="text-zinc-400 text-center py-6">Đang đọc file JSONL gốc...</div>}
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
                          ? 'bg-sky-950/30 border-sky-900/50'
                          : entry.kind === 'assistant'
                            ? 'bg-zinc-950 border-zinc-800'
                            : 'bg-zinc-950/60 border-zinc-800/60 font-mono text-[11px] text-zinc-400'
                      }`}
                    >
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                        {entry.kind} {entry.tool_name ? `(${entry.tool_name})` : ''}
                      </div>
                      <pre className="whitespace-pre-wrap break-words font-sans text-zinc-200">{entry.text}</pre>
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
    estimateSize: () => 124,
    overscan: 8,
  });

  const handleRescan = async () => {
    await api.rescanHistory();
    refetch();
  };

  return (
    <div className="flex flex-col h-full">
      <div className="p-2.5 border-b border-zinc-800 space-y-2 shrink-0">
        {/* Orca-style 3-tab Scope Segmented Control: Workspace | Project | All */}
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-zinc-950 border border-zinc-800/80 text-[11px]">
          {(
            [
              { id: 'workspace', label: 'Workspace' },
              { id: 'project', label: 'Project' },
              { id: 'all', label: 'All' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setScope(tab.id)}
              className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                scope === tab.id ? 'bg-zinc-800 text-zinc-100 shadow-xs' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sessions..."
            className="w-full pl-8 pr-8 py-1.5 text-xs rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500"
          />
          <button
            onClick={handleRescan}
            title="Refresh indexed history"
            className="absolute right-2 top-1.5 p-0.5 rounded text-zinc-500 hover:text-zinc-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin text-emerald-400' : ''}`} />
          </button>
        </div>

        <div className="flex items-center justify-between text-[10px] text-zinc-500 px-0.5">
          <span>{sessions.length} session{sessions.length === 1 ? '' : 's'}</span>
          <div className="flex gap-1">
            {(
              [
                { id: '', label: 'All' },
                { id: 'codex', label: 'Codex' },
                { id: 'antigravity', label: 'AGY' },
              ] as const
            ).map((pf) => (
              <button
                key={pf.id}
                onClick={() => setProviderFilter(pf.id)}
                className={`px-1.5 py-0.2 rounded cursor-pointer ${
                  providerFilter === pf.id
                    ? 'bg-emerald-500/15 text-emerald-300 font-medium'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {pf.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Virtualized History List (@tanstack/react-virtual) */}
      <div ref={listScrollRef} className="flex-1 min-h-0 overflow-y-auto p-2">
        {isLoading && <div className="text-xs text-zinc-500 text-center py-6">Đang tải lịch sử...</div>}
        {!isLoading && sessions.length === 0 && (
          <div className="text-xs text-zinc-500 text-center py-8 px-3">Chưa có session native nào khớp bộ lọc.</div>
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
                    paddingBottom: '8px',
                  }}
                >
                  <div className="rounded-lg border border-zinc-800/90 bg-zinc-900/60 hover:border-zinc-700 p-2.5 space-y-1.5 transition-colors">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-medium text-zinc-100 line-clamp-2 leading-snug">{sess.title}</div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-1.5 py-0.5 rounded text-[9px] uppercase font-mono bg-zinc-800 text-zinc-400">
                        {sess.provider}
                      </span>
                      {sess.last_account && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-500/15 text-sky-300 border border-sky-500/25">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              sess.last_account.status === 'ready' ? 'bg-emerald-400' : 'bg-amber-400'
                            }`}
                          />
                          Last: {sess.last_account.display_name}
                        </span>
                      )}
                      {mismatch && (
                        <span
                          title="Account cuối cùng của session này khác với Account mặc định đang set cho Workspace"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30"
                        >
                          <AlertCircle className="w-2.5 h-2.5" /> Khác acc WS
                        </span>
                      )}
                      {sess.availability === 'source_missing' && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-red-950 text-red-300 border border-red-900">
                          Source missing
                        </span>
                      )}
                    </div>

                    {sess.first_prompt && <p className="text-[11px] text-zinc-400 line-clamp-2">{sess.first_prompt}</p>}

                    <div className="flex items-center justify-between pt-1 text-[10px] text-zinc-500">
                      <span>
                        {sess.turn_count} turns {sess.model ? `· ${sess.model}` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => setLogSessionId(sess.id)}
                          className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center gap-1 cursor-pointer"
                        >
                          <FileText className="w-2.5 h-2.5" /> Log
                        </button>
                        <button
                          onClick={() => onRequestResume(sess.id)}
                          disabled={sess.availability === 'source_missing'}
                          className="px-2 py-0.5 rounded bg-emerald-600/90 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <Play className="w-2.5 h-2.5" /> Resume...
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
