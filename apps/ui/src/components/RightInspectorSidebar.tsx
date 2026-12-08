import { InspectorActivityContext } from './inspector/InspectorActivity';
import { useStartupBackground } from '../utils/startup';
import { scheduleIdlePrewarm } from '../utils/idlePrewarm';
import { useQuery } from '@tanstack/react-query';
import {
Check,
Copy,
File as FileIcon,
Files,
ListChecks,
X
} from 'lucide-react';
import React,{ lazy,Suspense,useMemo,useState } from 'react';
import type { WorkspaceDiffTarget } from '../api/client';
import {
api,
TerminalInfo
} from '../api/client';
import { useTranslation } from '../i18n';
import { loadHistoryPanel, loadExplorerPanel, loadPullRequestPanel, loadSourceControl } from '../utils/uiCodeLoaders';
import type { ExplorerPanelProps } from './inspector/ExplorerPanel';
import type { ActiveOpenDiffInfo, SourceControlPanelProps } from './inspector/SourceControl';
const HistoryPanel = lazy(loadHistoryPanel);
const ExplorerPanel = lazy(loadExplorerPanel);
const PullRequestPanel = lazy(loadPullRequestPanel);
const SourceControl = lazy(loadSourceControl);
import { TakoTooltip } from './TakoTooltip';

export type RightInspectorTabId = 'explorer' | 'sessions' | 'source-control' | 'checks';

const DEFAULT_TAB_ORDER: RightInspectorTabId[] = ['explorer', 'sessions', 'source-control', 'checks'];
const TAB_STORAGE_KEY = 'tako_right_inspector_tab_v1';
const TAB_ORDER_KEY = 'tako_right_inspector_order_v1';

/**
 * 2-square + 2-circle grid icon for Agent Session History.
 */
function AgentSessionHistoryIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path stroke="none" d="M0 0h24v24H0z" fill="none" />
      <path d="M14 4h6v6h-6z" />
      <path d="M4 14h6v6h-6z" />
      <path d="M17 17m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0" />
      <path d="M7 7m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0" />
    </svg>
  );
}

/**
 * Crisp 2-node Git branch icon matching modern source-control chrome.
 */
function GitBranchIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M15 6a9 9 0 0 0-9 9V3" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
    </svg>
  );
}

function buildCreatePrUrl(remoteUrl?: string, branch?: string): string | null {
  if (!remoteUrl) return null;
  let cleaned = remoteUrl.trim().replace(/\.git$/i, '');
  if (cleaned.startsWith('git@')) {
    cleaned = cleaned.replace(/^git@([^:]+):/, 'https://$1/');
  }
  if (!/^https?:\/\//i.test(cleaned)) return null;
  const br = encodeURIComponent(branch || 'main');
  if (cleaned.includes('gitlab')) {
    return `${cleaned}/-/merge_requests/new?merge_request[source_branch]=${br}`;
  }
  return `${cleaned}/compare/${br}?expand=1`;
}

function loadSavedTab(): RightInspectorTabId {
  const raw = localStorage.getItem(TAB_STORAGE_KEY) as RightInspectorTabId | null;
  if (raw && DEFAULT_TAB_ORDER.includes(raw)) return raw;
  return 'sessions';
}

function loadTabOrder(): RightInspectorTabId[] {
  try {
    const raw = localStorage.getItem(TAB_ORDER_KEY);
    if (!raw) return DEFAULT_TAB_ORDER;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_TAB_ORDER;
    const valid = parsed.filter((id: RightInspectorTabId) => DEFAULT_TAB_ORDER.includes(id));
    for (const id of DEFAULT_TAB_ORDER) {
      if (!valid.includes(id)) valid.push(id);
    }
    return valid;
  } catch {
    return DEFAULT_TAB_ORDER;
  }
}

/* ============================================================================
 * 1. FILE EXPLORER TAB PANEL
 * ============================================================================ */

const FILE_PREVIEW_ROW_HEIGHT = 20;
const FILE_PREVIEW_OVERSCAN = 24;

const FilePreviewModal: React.FC<{
  cwd: string;
  filePath: string;
  highlightLine?: number;
  onClose: () => void;
}> = ({ cwd, filePath, highlightLine, onClose }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  const fileQ = useQuery({
    queryKey: ['workspace-file', cwd, filePath],
    queryFn: () => api.workspaceFile(cwd, filePath),
    // Kernel FS watcher invalidates ['workspace-file', cwd, filePath] instantaneously on disk save.
    staleTime: 30_000,
  });

  const lines = useMemo(() => (fileQ.data?.content ?? '').split(/\r?\n/), [fileQ.data?.content]);

  // Close modal on Escape
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Track viewport height for windowed virtualization
  React.useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateHeight = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateHeight();
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset scroll position only when switching to a different file.
  const jumpedKeyRef = React.useRef<string>('');
  React.useEffect(() => {
    jumpedKeyRef.current = '';
    const el = scrollContainerRef.current;
    if (el && !highlightLine) {
      el.scrollTop = 0;
      setScrollTop(0);
    }
  }, [filePath]);

  // Jump to highlightLine once per (filePath, highlightLine) without yanking scroll on live reloads.
  React.useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !highlightLine || lines.length === 0) return;
    const key = `${filePath}:${highlightLine}`;
    if (jumpedKeyRef.current === key) return;
    jumpedKeyRef.current = key;
    const targetTop = Math.max(
      0,
      (highlightLine - 1) * FILE_PREVIEW_ROW_HEIGHT - Math.floor(el.clientHeight / 2),
    );
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
  }, [highlightLine, filePath, lines.length]);

  const totalLines = lines.length;
  const startIdx = Math.max(0, Math.floor(scrollTop / FILE_PREVIEW_ROW_HEIGHT) - FILE_PREVIEW_OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / FILE_PREVIEW_ROW_HEIGHT) + FILE_PREVIEW_OVERSCAN * 2;
  const endIdx = Math.min(totalLines, startIdx + visibleCount);
  const topSpacerHeight = startIdx * FILE_PREVIEW_ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (totalLines - endIdx) * FILE_PREVIEW_ROW_HEIGHT);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[82vh] flex flex-col rounded-[10px] tako-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.08] gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileIcon className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
            <span className="font-mono text-xs text-[#f0f0f0] truncate">{filePath}</span>
            {fileQ.data && (
              <span className="text-[10.5px] text-[#737373] shrink-0">
                {(fileQ.data.size / 1024).toFixed(1)} KB
                {fileQ.data.truncated ? ` (${t('inspector.truncated', 'truncated')})` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(filePath).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? t('common.copied', 'Copied') : t('inspector.copyPath', 'Copy path')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          ref={scrollContainerRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="flex-1 min-h-0 overflow-auto bg-[#0a0a0a] font-mono text-[11.5px] leading-5"
        >
          {fileQ.isLoading && (
            <div className="p-6 text-center text-[#737373]">{t('inspector.loadingFile', 'Loading file...')}</div>
          )}
          {fileQ.isError && (
            <div className="p-6 text-center text-rose-400">{(fileQ.error as Error).message}</div>
          )}
          {fileQ.data?.is_binary && (
            <div className="p-8 text-center text-[#acacac]">
              {t('inspector.binaryFile', 'Binary file cannot be previewed.')}
            </div>
          )}
          {fileQ.data && !fileQ.data.is_binary && (
            <table className="w-full border-collapse">
              <tbody>
                {topSpacerHeight > 0 && (
                  <tr aria-hidden="true" style={{ height: topSpacerHeight }}>
                    <td colSpan={2} />
                  </tr>
                )}
                {lines.slice(startIdx, endIdx).map((line, offset) => {
                  const lineNo = startIdx + offset + 1;
                  const isTarget = highlightLine === lineNo;
                  return (
                    <tr
                      key={lineNo}
                      style={{ height: FILE_PREVIEW_ROW_HEIGHT }}
                      className={isTarget ? 'bg-amber-400/15' : 'hover:bg-white/[0.03]'}
                    >
                      <td className="w-12 min-w-[48px] select-none text-right pr-3 pl-2 text-[#525252] border-r border-white/[0.05] align-top tabular-nums">
                        {lineNo}
                      </td>
                      <td className="pl-3 pr-4 whitespace-pre text-[#e5e5e5]">{line || ' '}</td>
                    </tr>
                  );
                })}
                {bottomSpacerHeight > 0 && (
                  <tr aria-hidden="true" style={{ height: bottomSpacerHeight }}>
                    <td colSpan={2} />
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};

export const FileExplorerPanel: React.FC<ExplorerPanelProps> = props => {
  const [preview, setPreview] = useState<{ path: string; line?: number } | null>(null);
  React.useEffect(() => setPreview(null), [props.cwd]);
  return <>
    <ExplorerPanel {...props} onOpenFile={props.onOpenFile ?? ((_cwd, path, options) => setPreview({ path, line: options?.line }))} />
    {props.cwd && preview && <FilePreviewModal cwd={props.cwd} filePath={preview.path} highlightLine={preview.line} onClose={() => setPreview(null)} />}
  </>;
};
const SourceControlPanel: React.FC<SourceControlPanelProps> = props => <SourceControl {...props} />;


/* ============================================================================
 * 4. RIGHT INSPECTOR SIDEBAR SHELL (TOP ACTIVITY BAR + 4 TABS)
 * ============================================================================ */

interface RightInspectorSidebarProps {
  visible?: boolean;
  activeProjectId?: string;
  onOpenTerminal?: (cwd: string) => void;
  onAddProject?: (path: string) => void;
  onFileOperation?: ExplorerPanelProps['onFileOperation'];
  onBeforeDiscard?: SourceControlPanelProps['onBeforeDiscard'];
  activeOpenFile?: ActiveOpenDiffInfo | null;
  onOpenGitGraph?: (cwd: string) => void;
  activeFilePath?: string;
  activeWorktreePath?: string;
  terminalFolderRequest?: { cwd: string; workspaceCwd?: string; nonce: number };
  workspaceTabs: TerminalInfo[];
  focusExplorerSearchNonce?: number;
  onExplorerSearchFocused?: () => void;
  onSelectTab: (tabId: string) => void;
  onOpenFile?: (
    cwd: string,
    filePath: string,
    opts?: { line?: number; preview?: boolean; splitRight?: boolean },
  ) => void;
  onOpenDiff?: (
    cwd: string,
    target: WorkspaceDiffTarget,
    opts?: { preview?: boolean; splitRight?: boolean },
  ) => void;
  onJumpToWorkspace?: (projectId?: string, cwd?: string) => void;
  onRequestResume: (sessionId: string) => void;
}

export const RightInspectorSidebar: React.FC<RightInspectorSidebarProps> = ({
  visible = true,
  activeProjectId,
  onOpenTerminal,
  onAddProject,
  onFileOperation,
  onBeforeDiscard,
  activeOpenFile,
  onOpenGitGraph,
  activeFilePath,
  activeWorktreePath,
  terminalFolderRequest,
  workspaceTabs,
  focusExplorerSearchNonce = 0,
  onExplorerSearchFocused,
  onSelectTab,
  onOpenFile,
  onOpenDiff,
  onJumpToWorkspace,
  onRequestResume,
}) => {
  const [explorerReveal, setExplorerReveal] = useState<{path: string; nonce: number} | undefined>();
  const [terminalExplorerCwd, setTerminalExplorerCwd] = useState<string>();
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<RightInspectorTabId>(() => loadSavedTab());
  const [activatedTabs, setActivatedTabs] = useState(() => new Set<RightInspectorTabId>(visible ? [activeTab] : []));
  const activationReady = useStartupBackground(true, true);
  React.useEffect(() => {
    if (!activationReady) return;
    let stopped = false;
    const loaders = { explorer: loadExplorerPanel, sessions: loadHistoryPanel, 'source-control': loadSourceControl, checks: loadPullRequestPanel };
    const cancel = scheduleIdlePrewarm(DEFAULT_TAB_ORDER.map(id => async () => {
      await loaders[id]();
      if (!stopped) setActivatedTabs(previous => previous.has(id) ? previous : new Set([...previous, id]));
    }));
    return () => { stopped = true; cancel(); };
  }, [activationReady]);

  const [tabOrder, setTabOrder] = useState<RightInspectorTabId[]>(() => loadTabOrder());
  const [draggingTab, setDraggingTab] = useState<RightInspectorTabId | null>(null);
  const selectTab = (id: RightInspectorTabId) => {
    setActivatedTabs(previous => previous.has(id) ? previous : new Set([...previous, id]));
    setActiveTab(id);
    localStorage.setItem(TAB_STORAGE_KEY, id);
  };

  React.useEffect(() => {
    setTerminalExplorerCwd(undefined);
    setExplorerReveal(undefined);
  }, [activeWorktreePath]);
  React.useEffect(() => {
    if (!terminalFolderRequest || terminalFolderRequest.workspaceCwd !== activeWorktreePath) return;
    setTerminalExplorerCwd(terminalFolderRequest.cwd);
    setExplorerReveal(undefined);
    selectTab('explorer');
  }, [terminalFolderRequest, activeWorktreePath]);

  React.useEffect(() => {
    if (!focusExplorerSearchNonce) return;
    selectTab('explorer');
  }, [focusExplorerSearchNonce]);

  const renderPanel = (id: RightInspectorTabId, children: React.ReactNode) => {
    const active = visible && activeTab === id;
    if (!active && !activatedTabs.has(id)) return null;
    return <InspectorActivityContext.Provider key={id} value={active}>
      <div data-inspector-panel={id} aria-hidden={!active} inert={!active}
        className="flex-1 min-h-0 flex-col" style={{display: active ? 'flex' : 'none'}}>
        <Suspense fallback={<div role="status" className="m-auto text-xs text-[#acacac]">{t('common.loading', 'Loading...')}</div>}>
          {children}
        </Suspense>
      </div>
    </InspectorActivityContext.Provider>;
  };

  const reorderTabs = (sourceId: RightInspectorTabId, targetId: RightInspectorTabId) => {
    if (sourceId === targetId) return;
    setTabOrder((prev) => {
      const next = prev.filter((id) => id !== sourceId);
      const idx = next.indexOf(targetId);
      next.splice(idx >= 0 ? idx : next.length, 0, sourceId);
      try {
        localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const tabMeta: Record<
    RightInspectorTabId,
    { label: string; icon: React.ReactNode; badge?: number }
  > = {
    explorer: {
      label: t('inspector.tabExplorer', 'Explorer'),
      icon: <Files className="w-4 h-4" />,
    },
    sessions: {
      label: t('inspector.tabAgents', 'Agents'),
      icon: <AgentSessionHistoryIcon size={16} />,
    },
    'source-control': {
      label: t('inspector.tabSourceControl', 'Source Control'),
      icon: <GitBranchIcon className="w-4 h-4" />,
    },
    checks: {
      label: t('inspector.tabChecks', 'Checks'),
      icon: <ListChecks className="w-4 h-4" />,
    },
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#171717] text-[#f0f0f0]">
      {/* Top Activity Bar (4 sortable icon tabs + crisp bottom active indicator) */}
      <div className="h-[36px] min-h-[36px] shrink-0 flex items-center px-1.5 border-b border-white/[0.07] bg-[#171717] select-none">
        {tabOrder.map((id) => {
          const meta = tabMeta[id];
          const isActive = activeTab === id;
          return (
            <TakoTooltip key={id} content={meta.label}>
              <button
                type="button"
                aria-label={meta.label}
                aria-pressed={isActive}
                draggable
                onDragStart={() => setDraggingTab(id)}
                onDragEnd={() => setDraggingTab(null)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggingTab && draggingTab !== id) {
                    reorderTabs(draggingTab, id);
                  }
                  setDraggingTab(null);
                }}
                onClick={() => selectTab(id)}
                className={`relative flex h-[36px] w-9 shrink-0 items-center justify-center transition-colors cursor-pointer ${isActive
                    ? 'text-[#f0f0f0]'
                    : 'text-[#acacac]/75 hover:text-[#f0f0f0]'
                  } ${draggingTab === id ? 'opacity-40' : ''}`}
              >
                {meta.icon}
                {meta.badge !== undefined && (
                  <span className="absolute top-1 right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-white/[0.14] text-[#f0f0f0] text-[9px] font-semibold flex items-center justify-center leading-none">
                    {meta.badge > 99 ? '99+' : meta.badge}
                  </span>
                )}
                {isActive && (
                  <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-[#f0f0f0]" />
                )}
              </button>
            </TakoTooltip>
          );
        })}
      </div>

      {/* Active Tab Panel */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'explorer' && terminalExplorerCwd && <button type="button" onClick={() => setTerminalExplorerCwd(undefined)} className="px-3 py-2 text-left text-xs text-[#a1a1aa] hover:text-white">{t('inspector.backToWorkspace', 'Back to workspace')}</button>}
        {renderPanel('explorer', (
          <FileExplorerPanel
            cwd={terminalExplorerCwd || activeWorktreePath}
            onOpenTerminal={onOpenTerminal}
            onAddProject={onAddProject}
            onFileOperation={onFileOperation}
            activeFilePath={activeFilePath}
            revealRequest={explorerReveal}
            focusContentsNonce={visible && activeTab === 'explorer' ? focusExplorerSearchNonce : 0}
            onContentsFocused={onExplorerSearchFocused}
            onOpenFile={onOpenFile}
          />
        ))}
        {renderPanel('sessions', (
          <HistoryPanel
            activeProjectId={activeProjectId}
            activeWorktreePath={activeWorktreePath}
            workspaceTabs={workspaceTabs}
            onSelectTab={onSelectTab}
            onJumpToWorkspace={onJumpToWorkspace}
            onRequestResume={onRequestResume}
          />
        ))}
        {renderPanel('source-control', (
          <SourceControlPanel
            cwd={activeWorktreePath}
            onOpenFile={onOpenFile}
            activeOpenFile={activeOpenFile}
            onOpenGitGraph={onOpenGitGraph}
            onJumpToWorktree={wtPath => onJumpToWorkspace?.(activeProjectId, wtPath)}
            onBeforeDiscard={onBeforeDiscard}
            onOpenPullRequests={() => selectTab('checks')}
            onRevealInExplorer={path => { setTerminalExplorerCwd(undefined); setExplorerReveal({ path, nonce: Date.now() }); selectTab('explorer'); }}
            onOpenDiff={onOpenDiff}
          />
        ))}
        {renderPanel('checks', <PullRequestPanel cwd={activeWorktreePath} />)}
      </div>
    </div>
  );
};
