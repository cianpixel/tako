import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Globe,
  MessageSquare,
  FileText,
  GitCompareArrows,
  Plus,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import type { TerminalInfo } from '../api/client';
import { useTranslation } from '../i18n';
import { resolveTerminalProvider, type TerminalProvider } from '../utils/terminalProvider';
import {
  AntigravityIcon,
  CmdIcon,
  GitBashIcon,
  OpenAIIcon,
  PowerShellIcon,
} from './ProviderIcons';
import { AgentStateDot, type AgentDotState } from './WorkspaceTreePanel';
import { TakoLogo } from './TakoLogo';
import { SidebarToggleIcon } from './SidebarToggleIcon';

const SHEET_CURVE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const SHEET_SHOW_MS = 480;
const SHEET_HIDE_MS = 300;
const SWIPE_SETTLE_MS = 250;
const EDGE_RESISTANCE = 0.25;

export interface MobileTabItem {
  id: string;
  kind: 'terminal' | 'editor';
  title: string;
  detail?: string;
  terminal?: TerminalInfo;
  provider?: TerminalProvider | null;
  editorMode?: 'edit' | 'diff' | 'combined-diff' | 'git-graph' | 'chat' | 'browser';
  isDirty?: boolean;
  dotState?: AgentDotState;
  group: 'needs-you' | 'working' | 'other';
  stateWord?: string;
}

interface MobileSessionTabBarProps {
  items: MobileTabItem[];
  activeTabId: string | null;
  workspaceName?: string;
  branchName?: string;
  onOpenWorkspaces: () => void;
  onOpenInspector: () => void;
  onSelectTab: (id: string) => void;
  onOpenTabActions: (item: MobileTabItem) => void;
  onCloseTab: (item: MobileTabItem) => void;
  onNewTab: (anchorEl?: HTMLElement | null) => void;
}

function renderTabIcon(item: MobileTabItem, sizeClass = 'w-3.5 h-3.5') {
  if (item.kind === 'editor') {
    if (item.editorMode === 'chat') return <MessageSquare className={`${sizeClass} text-[#acacac] shrink-0`} />;
    if (item.editorMode === 'browser') return <Globe className={`${sizeClass} text-[#acacac] shrink-0`} />;
    return item.editorMode === 'edit' ? (
      <FileText className={`${sizeClass} text-sky-400 shrink-0`} />
    ) : (
      <GitCompareArrows className={`${sizeClass} text-amber-400 shrink-0`} />
    );
  }
  const cmdLower = (item.terminal?.command ?? '').toLowerCase();
  const titleLower = item.title.toLowerCase();
  const provider = item.provider ?? resolveTerminalProvider(item.terminal);
  if (provider === 'codex') {
    return <OpenAIIcon className={`${sizeClass} text-[#e5e5e5] shrink-0`} />;
  }
  if (provider === 'antigravity') {
    return <AntigravityIcon className={`${sizeClass} shrink-0`} />;
  }
  if (
    cmdLower.includes('powershell') ||
    cmdLower.includes('pwsh') ||
    titleLower.includes('powershell') ||
    titleLower.includes('pwsh')
  ) {
    return <PowerShellIcon className={`${sizeClass} shrink-0`} />;
  }
  if (cmdLower.includes('cmd.exe') || cmdLower === 'cmd' || titleLower.includes('cmd')) {
    return <CmdIcon className={`${sizeClass} shrink-0`} />;
  }
  if (cmdLower.includes('bash') || titleLower.includes('bash')) {
    return <GitBashIcon className={`${sizeClass} shrink-0`} />;
  }
  return <TerminalIcon className={`${sizeClass} text-[#acacac] shrink-0`} />;
}

export const MobileSessionTabBar: React.FC<MobileSessionTabBarProps> = ({
  items,
  activeTabId,
  workspaceName,
  branchName,
  onOpenWorkspaces,
  onOpenInspector,
  onSelectTab,
  onOpenTabActions,
  onCloseTab,
  onNewTab,
}) => {
  const { t } = useTranslation();
  const [sheetOpen, setSheetOpen] = useState(false);
  const plusBtnRef = useRef<HTMLButtonElement | null>(null);

  // Close the tabs sheet whenever the last tab is removed so creating a new tab later never reopens it.
  useEffect(() => {
    if (items.length === 0 && sheetOpen) {
      setSheetOpen(false);
    }
  }, [items.length, sheetOpen]);

  // Swipe gesture state on the active tab cell
  const tabCellRef = useRef<HTMLDivElement | null>(null);
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number; t: number; locked: 'h' | 'v' | null }>({
    x: 0,
    y: 0,
    t: 0,
    locked: null,
  });
  const dragEndedAtRef = useRef(0);

  const activeIndex = items.findIndex((it) => it.id === activeTabId);
  const active = activeIndex >= 0 ? items[activeIndex] : items[0];
  const previous = activeIndex > 0 ? items[activeIndex - 1] : undefined;
  const next = activeIndex >= 0 && activeIndex < items.length - 1 ? items[activeIndex + 1] : undefined;

  const othersNeedYou = items.some((it) => it.id !== active?.id && it.group === 'needs-you');
  const tabCount = items.length;

  const countLabel =
    tabCount === 1
      ? t('mobileTabs.oneTab', '1 tab')
      : t('mobileTabs.tabCount', '{{count}} tabs', { count: tabCount });

  const contextLabel = (active ? [workspaceName, branchName] : [branchName]).filter(Boolean).join(' · ');
  const title = active?.title || workspaceName || 'Tako';

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (items.length <= 1) return;
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now(), locked: null };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (items.length <= 1) return;
    const touch = e.touches[0];
    if (!touch) return;
    const start = touchStartRef.current;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    if (!start.locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        start.locked = 'v';
        return;
      }
      if (Math.abs(dx) > 12) {
        start.locked = 'h';
        setDragging(true);
      } else {
        return;
      }
    }
    if (start.locked !== 'h') return;

    const hasTarget = dx > 0 ? Boolean(previous) : Boolean(next);
    setDragX(hasTarget ? dx : dx * EDGE_RESISTANCE);
  };

  const handleTouchEnd = () => {
    const start = touchStartRef.current;
    if (start.locked !== 'h') {
      touchStartRef.current.locked = null;
      return;
    }
    dragEndedAtRef.current = Date.now();
    const width = tabCellRef.current?.clientWidth || 240;
    const dt = Math.max(1, Date.now() - start.t);
    const velocity = Math.abs(dragX) / (dt / 1000);
    const direction = dragX > 0 ? 1 : -1;
    const target = direction === 1 ? previous : next;

    setDragging(false);
    if (target && (Math.abs(dragX) > width * 0.4 || velocity > 550)) {
      navigator.vibrate?.(10);
      onSelectTab(target.id);
    }
    setDragX(0);
    touchStartRef.current.locked = null;
  };

  const cellWidth = tabCellRef.current?.clientWidth || 240;
  const contentOpacity = 1 - Math.min(Math.abs(dragX) / Math.max(cellWidth, 1), 1) * 0.6;

  return (
    <>
      <header className="md:hidden h-12 shrink-0 flex items-center px-1 bg-[#171717] border-b border-white/[0.07] select-none">
        <button
          type="button"
          onClick={onOpenWorkspaces}
          aria-label={t('app.toggleLeftSidebar', 'Toggle Workspaces Sidebar')}
          aria-haspopup="dialog"
          className="w-10 h-10 shrink-0 inline-flex items-center justify-center rounded-[4px] text-[#acacac] hover:text-[#f0f0f0] active:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-[#acacac] cursor-pointer"
        >
          <SidebarToggleIcon side="left" />
        </button>
        {/* Swipe between sessions without adding another row to the header. */}
        <div
          ref={tabCellRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          className="flex-1 min-w-0 h-full overflow-hidden touch-pan-y"
        >
          <button
            type="button"
            onClick={() => {
              if (Date.now() - dragEndedAtRef.current < 350) return;
              if (active?.kind === 'terminal') onOpenTabActions(active);
              else if (active) setSheetOpen(true);
              else onOpenWorkspaces();
            }}
            title={[title, contextLabel].filter(Boolean).join('\n')}
            aria-label={title}
            className="w-full h-full flex items-center px-1.5 rounded-[4px] text-left active:bg-white/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#acacac] cursor-pointer"
          >
            <div
              style={{
                transform: `translate3d(${dragX}px, 0, 0)`,
                opacity: contentOpacity,
                transition: dragging ? 'none' : `transform ${SWIPE_SETTLE_MS}ms ${SHEET_CURVE}, opacity ${SWIPE_SETTLE_MS}ms ${SHEET_CURVE}`,
              }}
              className="flex flex-col items-start gap-0.5 min-w-0 flex-1"
            >
              <span className="flex items-center gap-1.5 min-w-0 max-w-full">
                {active ? renderTabIcon(active, 'w-3.5 h-3.5') : <TakoLogo className="w-3.5 h-3.5 shrink-0" />}
                <span className="truncate text-[13px] leading-[17px] font-medium text-[#f0f0f0] min-w-0">{title}</span>
                {active?.isDirty && <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />}
                {active?.dotState && active.dotState !== 'idle' && <AgentStateDot state={active.dotState} size="md" />}
              </span>
              {contextLabel && <span className="w-full truncate pl-5 text-[11px] leading-[13px] text-[#898989]">{contextLabel}</span>}
            </div>
          </button>
        </div>

        <button
          ref={plusBtnRef}
          type="button"
          onClick={() => tabCount ? setSheetOpen(true) : onNewTab(plusBtnRef.current)}
          aria-label={tabCount ? countLabel : t('app.newTabTooltip', 'New Tab')}
          className="w-9 h-10 shrink-0 inline-flex items-center justify-center rounded-[4px] text-[#acacac] hover:text-[#f0f0f0] active:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-[#acacac] cursor-pointer"
        >
          {tabCount ? <span className="relative min-w-[18px] h-[18px] px-[3px] rounded-[4px] border border-current inline-flex items-center justify-center">
            <span className="text-[10px] font-medium tabular-nums leading-none">
              {tabCount}
            </span>
            {othersNeedYou && (
              <span className="absolute -top-[6px] -right-[7px] w-[9px] h-[9px] rounded-full bg-[#ff6568] border-2 border-[#171717]" />
            )}
          </span> : <Plus size={17} />}
        </button>
        <button
          type="button"
          onClick={onOpenInspector}
          aria-label={t('app.openRightInspector', 'Open Right Inspector')}
          aria-haspopup="dialog"
          className="w-10 h-10 shrink-0 inline-flex items-center justify-center rounded-[4px] text-[#acacac] hover:text-[#f0f0f0] active:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-[#acacac] cursor-pointer"
        >
          <SidebarToggleIcon side="right" />
        </button>
      </header>

      {/* All Tabs Bottom Sheet */}
      <MobileSessionTabsSheet
        open={sheetOpen && items.length > 0}
        items={items}
        activeTabId={active?.id ?? null}
        workspaceName={workspaceName}
        onClose={() => setSheetOpen(false)}
        onSelectTab={(id) => {
          onSelectTab(id);
          setSheetOpen(false);
        }}
        onCloseTab={onCloseTab}
        onNewTab={() => {
          setSheetOpen(false);
          window.setTimeout(() => onNewTab(plusBtnRef.current), 180);
        }}
      />
    </>
  );
};

interface MobileSessionTabsSheetProps {
  open: boolean;
  items: MobileTabItem[];
  activeTabId: string | null;
  workspaceName?: string;
  onClose: () => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (item: MobileTabItem) => void;
  onNewTab: () => void;
}

const GROUP_ORDER: readonly ('needs-you' | 'working' | 'other')[] = [
  'needs-you',
  'working',
  'other',
];

const MobileSessionTabsSheet: React.FC<MobileSessionTabsSheetProps> = ({
  open,
  items,
  activeTabId,
  workspaceName,
  onClose,
  onSelectTab,
  onCloseTab,
  onNewTab,
}) => {
  const { t } = useTranslation();
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartYRef = useRef(0);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setDragY(0);
      setDragging(false);
      return;
    }
    setEntered(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setDragY(0);
      setDragging(false);
    }, SHEET_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open || !mounted) return;
    sheetRef.current?.getBoundingClientRect();
    const raf = requestAnimationFrame(() => {
      setEntered(true);
    });
    return () => cancelAnimationFrame(raf);
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const sections = useMemo(() => {
    return GROUP_ORDER.map((group) => ({
      group,
      rows: items.filter((it) => it.group === group),
    })).filter((s) => s.rows.length > 0);
  }, [items]);

  if (!mounted) return null;

  const sectionTitles: Record<'needs-you' | 'working' | 'other', string> = {
    'needs-you': t('mobileTabs.needsYou', 'Needs you'),
    working: t('mobileTabs.working', 'Working'),
    other: t('mobileTabs.everythingElse', 'Everything else'),
  };

  const title =
    items.length === 1
      ? t('mobileTabs.oneTab', '1 tab')
      : t('mobileTabs.tabCount', '{{count}} tabs', { count: items.length });

  const sheetTransform = entered
    ? dragY > 0
      ? `translate3d(0, ${dragY}px, 0)`
      : 'translate3d(0, 0, 0)'
    : 'translate3d(0, 100%, 0)';

  return createPortal(
    <div
      className="md:hidden fixed inset-0 z-[60] flex items-end justify-center"
      onClick={onClose}
    >
      {/* Backdrop: exact rgba(0,0,0,0.55), no blur */}
      <div
        className="absolute inset-0"
        style={{
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          opacity: entered ? Math.max(0, 1 - dragY / 320) : 0,
          transition: dragging
            ? 'none'
            : `opacity ${entered ? SHEET_SHOW_MS : SHEET_HIDE_MS}ms ${SHEET_CURVE}`,
        }}
      />

      {/* Sheet surface */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{
          transform: sheetTransform,
          transition: dragging
            ? 'none'
            : `transform ${entered ? SHEET_SHOW_MS : SHEET_HIDE_MS}ms ${SHEET_CURVE}`,
          boxShadow: '0 -2px 10px rgba(0, 0, 0, 0.2)',
          willChange: 'transform',
        }}
        className="relative w-full max-h-[82dvh] flex flex-col rounded-t-[24px] bg-[#171717] overflow-hidden text-[#fafafa]"
      >
        {/* Drag handle */}
        <div
          onPointerDown={(e) => {
            dragStartYRef.current = e.clientY;
            setDragging(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragging) return;
            setDragY(Math.max(0, e.clientY - dragStartYRef.current));
          }}
          onPointerUp={() => {
            if (!dragging) return;
            setDragging(false);
            if (dragY > 72) onClose();
            else setDragY(0);
          }}
          onPointerCancel={() => {
            setDragging(false);
            setDragY(0);
          }}
          className="flex justify-center pt-2 pb-3 shrink-0 touch-none cursor-grab active:cursor-grabbing"
        >
          <div className="w-9 h-[5px] rounded-full bg-[#898989]/50" />
        </div>

        {/* SheetHeader: spacer | centered title + subtitle | "+" button */}
        <div className="flex items-center px-3 pb-3 shrink-0">
          <div className="w-9" />
          <div className="flex-1 min-w-0 text-center">
            <div className="text-[15px] font-semibold text-[#fafafa] truncate">{title}</div>
            {workspaceName && (
              <div className="text-[12px] text-[#898989] truncate">{workspaceName}</div>
            )}
          </div>
          <button
            type="button"
            onClick={onNewTab}
            aria-label={t('app.newTabTooltip', 'New Tab')}
            className="w-9 h-9 rounded-full bg-[#262626] active:opacity-70 inline-flex items-center justify-center text-[#fafafa] shrink-0 cursor-pointer"
          >
            <Plus size={18} strokeWidth={2.2} />
          </button>
        </div>

        {/* Grouped Tab Rows */}
        <div className="overflow-y-auto px-3 pb-[calc(env(safe-area-inset-bottom)+28px)] space-y-4">
          {sections.map((section) => (
            <div key={section.group} className="space-y-1.5">
              {sections.length > 1 && (
                <div className="text-[11px] font-semibold uppercase tracking-[0.8px] text-[#898989] px-1">
                  {sectionTitles[section.group]}
                </div>
              )}
              <div className="rounded-[16px] bg-[#262626] overflow-hidden">
                {section.rows.map((row, rowIdx) => {
                  const current = row.id === activeTabId;
                  const showDot = row.dotState && row.dotState !== 'idle';
                  const hasDetail = Boolean(row.stateWord || row.detail);
                  return (
                    <React.Fragment key={row.id}>
                      {rowIdx > 0 && (
                        <div className="h-px bg-white/[0.07] ml-[62px]" />
                      )}
                      <div
                        onClick={() => onSelectTab(row.id)}
                        className="min-h-[52px] flex items-center gap-3 px-4 py-2 active:bg-[rgba(120,120,128,0.36)] transition-colors cursor-pointer"
                      >
                        {/* 34x34 Tile with corner AgentStateDot badge */}
                        <div className="relative w-[34px] h-[34px] rounded-[10px] bg-[rgba(120,120,128,0.36)] flex items-center justify-center shrink-0">
                          {renderTabIcon(row, 'w-[17px] h-[17px]')}
                          {showDot && (
                            <span className="absolute -top-1 -right-1 p-[2px] rounded-full bg-[#262626]">
                              <AgentStateDot state={row.dotState!} size="sm" />
                            </span>
                          )}
                        </div>

                        {/* Title + optional Detail (only when stateWord or non-redundant detail exists) */}
                        <div className="flex-1 min-w-0">
                          <div className="text-[15px] font-medium leading-[20px] text-[#fafafa] truncate">
                            {row.title}
                          </div>
                          {hasDetail && (
                            <div className="text-[13px] leading-[17px] text-[#acacac] truncate mt-[1px]">
                              {row.stateWord && (
                                <span
                                  className={
                                    row.dotState === 'failed'
                                      ? 'text-[#ff6568]'
                                      : row.group === 'needs-you'
                                        ? 'text-[#fdba74]'
                                        : ''
                                  }
                                >
                                  {row.stateWord}
                                </span>
                              )}
                              {row.stateWord && row.detail ? ' · ' : ''}
                              {row.detail}
                            </div>
                          )}
                        </div>

                        {current && (
                          <Check size={18} strokeWidth={2.6} className="text-[#3276f2] shrink-0" />
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseTab(row);
                          }}
                          aria-label={t('common.close', 'Close')}
                          className="w-7 h-7 rounded-full inline-flex items-center justify-center text-[#898989] hover:text-[#fafafa] active:bg-white/[0.1] shrink-0 cursor-pointer"
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
};
