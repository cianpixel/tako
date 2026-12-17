import React, { Children, isValidElement, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const ORDER_KEY = 'tako_workspace_tab_order_v1';
type TabElement = React.ReactElement<{ 'data-tab-id'?: string; 'data-pinned'?: boolean }>;

function loadOrder(workspace: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(ORDER_KEY) || '{}')?.[workspace];
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

/** Content-sized tabs, horizontal overflow controls and workspace-local drag ordering. */
export function WorkspaceTabStrip({ children, workspace, activeId, onActivate, label }: {
  children: React.ReactNode;
  workspace: string;
  activeId: string | null;
  onActivate: (id: string) => void;
  label: string;
}) {
  const [saved, setSaved] = useState(() => ({ workspace, ids: loadOrder(workspace) }));
  const scroller = useRef<HTMLDivElement>(null);
  const dragged = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const items = Children.toArray(children);
  const tabs = items.filter((item): item is TabElement => isValidElement(item) && Boolean((item.props as TabElement['props'])['data-tab-id']));
  const actions = items.filter((item) => !isValidElement(item) || !(item.props as TabElement['props'])['data-tab-id']);
  const order = saved.workspace === workspace ? saved.ids : loadOrder(workspace);
  const sorted = [...tabs].sort((a, b) => {
    const pin = Number(Boolean(b.props['data-pinned'])) - Number(Boolean(a.props['data-pinned']));
    if (pin) return pin;
    const ai = order.indexOf(a.props['data-tab-id']!);
    const bi = order.indexOf(b.props['data-tab-id']!);
    return (ai < 0 ? order.length + tabs.indexOf(a) : ai) - (bi < 0 ? order.length + tabs.indexOf(b) : bi);
  });
  const ids = sorted.map((item) => item.props['data-tab-id']!);
  const layoutKey = ids.join('|');
  const syncOverflow = () => {
    const el = scroller.current;
    if (!el) return;
    const next = { left: el.scrollLeft > 1, right: el.scrollWidth - el.clientWidth - el.scrollLeft > 1 };
    setOverflow((prev) => prev.left === next.left && prev.right === next.right ? prev : next);
  };
  useLayoutEffect(() => {
    syncOverflow();
    const observer = new ResizeObserver(syncOverflow);
    const el = scroller.current;
    if (el) { observer.observe(el); for (const child of el.children) observer.observe(child); }
    return () => observer.disconnect();
  }, [layoutKey]);
  useEffect(() => {
    const el = scroller.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !scroller.current) return;
    const rect = el.getBoundingClientRect(), bounds = scroller.current.getBoundingClientRect();
    if (rect.left < bounds.left) scroller.current.scrollLeft -= bounds.left - rect.left;
    else if (rect.right > bounds.right) scroller.current.scrollLeft += rect.right - bounds.right;
  }, [activeId, workspace, layoutKey]);
  const targetTab = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[data-tab-id]') : null;
  const scroll = (direction: number) => scroller.current?.scrollBy({ left: direction * Math.max(120, scroller.current.clientWidth * 0.65), behavior: 'smooth' });
  const hasOverflow = overflow.left || overflow.right;
  return <div className="workspace-tabs hidden md:flex flex-1 min-w-0 items-center h-full">
    <div className="relative flex min-w-0 h-full">
    {hasOverflow && <button type="button" aria-label="Scroll tabs left" disabled={!overflow.left} className="workspace-tab-scroll" onClick={() => scroll(-1)}><ChevronLeft className="size-3.5" /></button>}
    <div
      ref={scroller}
      role="tablist"
      aria-label={label}
      className="workspace-tab-strip flex items-center min-w-0 h-full overflow-x-auto no-scrollbar"
      onScroll={syncOverflow}
      onWheel={(event) => { if (hasOverflow && Math.abs(event.deltaY) > Math.abs(event.deltaX)) { scroller.current!.scrollLeft += event.deltaY; } }}
      onKeyDown={(event) => {
        const tab = targetTab(event.target);
        if (!tab || event.target instanceof HTMLInputElement || event.target !== tab) return;
        const i = ids.indexOf(tab.dataset.tabId!);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : event.key === 'ArrowRight' ? (i + 1) % ids.length : event.key === 'ArrowLeft' ? (i - 1 + ids.length) % ids.length : -1;
        if (next < 0) return;
        event.preventDefault();
        onActivate(ids[next]);
        const nextElement = [...scroller.current!.children].find((el) => (el as HTMLElement).dataset.tabId === ids[next]) as HTMLElement;
        nextElement?.focus();
      }}
      onDragStart={(event) => {
        const tab = targetTab(event.target);
        if (!tab || tab.querySelector('input')) { event.preventDefault(); return; }
        dragged.current = tab.dataset.tabId!;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-tako-tab', dragged.current);
        const preview = document.createElement('div');
        preview.className = 'workspace-tab-drag-preview';
        preview.style.width = `${Math.max(100, Math.min(280, tab.getBoundingClientRect().width))}px`;
        const icon = tab.querySelector('[data-tab-drag-icon]');
        if (icon) preview.appendChild(icon.cloneNode(true));
        const label = document.createElement('span');
        label.className = 'workspace-tab-drag-preview-label';
        label.textContent = tab.querySelector('[data-tab-drag-label]')?.textContent || '';
        preview.appendChild(label);
        document.body.appendChild(preview);
        event.dataTransfer.setDragImage(preview, Math.min(30, tab.clientWidth / 2), 14);
        requestAnimationFrame(() => preview.remove());
      }}
      onDragOver={(event) => {
        if (!dragged.current) return;
        const tab = targetTab(event.target);
        if (!tab || tab.dataset.tabId === dragged.current) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const rect = tab.getBoundingClientRect();
        setDrop({ id: tab.dataset.tabId!, after: event.clientX > rect.left + rect.width / 2 });
      }}
      onDrop={(event) => {
        if (!dragged.current || !drop) return;
        event.preventDefault();
        const next = ids.filter((id) => id !== dragged.current);
        next.splice(next.indexOf(drop.id) + Number(drop.after), 0, dragged.current);
        setSaved({ workspace, ids: next });
        try { const all = JSON.parse(localStorage.getItem(ORDER_KEY) || '{}'); localStorage.setItem(ORDER_KEY, JSON.stringify({ ...all, [workspace]: next })); } catch { /* Storage can be unavailable. */ }
        dragged.current = null;
        setDrop(null);
      }}
      onDragEnd={() => { dragged.current = null; setDrop(null); }}
    >
      {sorted.map((tab) => React.cloneElement(tab as React.ReactElement<Record<string, unknown>>, {
        draggable: !tab.props['data-pinned'],
        'data-tab-drop': drop && drop.id === tab.props['data-tab-id'] ? drop.after ? 'after' : 'before' : undefined,
      }))}
    </div>
    {hasOverflow && <button type="button" aria-label="Scroll tabs right" disabled={!overflow.right} className="workspace-tab-scroll" onClick={() => scroll(1)}><ChevronRight className="size-3.5" /></button>}
    </div>
    {actions}
  </div>;
}
