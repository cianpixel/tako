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
      onPointerDown={(event) => {
        const tab = targetTab(event.target);
        if (!tab || !event.isPrimary || event.button !== 0 || tab.hasAttribute('data-pinned') || (event.target as Element).closest('button,input')) return;
        const pointerId = event.pointerId, sourceId = tab.dataset.tabId!;
        const startX = event.clientX, startY = event.clientY, bounds = tab.getBoundingClientRect();
        const offsetX = startX - bounds.left, offsetY = startY - bounds.top;
        let preview: HTMLDivElement | null = null;
        let insertion: {id: string; after: boolean} | null = null;
        let started = false;
        const notify = (phase: string, x: number, y: number) => window.dispatchEvent(new CustomEvent('tako:tab-pointer-drag', {detail:{phase,id:sourceId,x,y}}));
        const cleanup = () => {
          document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
          document.removeEventListener('pointercancel', cancel); window.removeEventListener('blur', cancel);
          document.removeEventListener('keydown', keydown); preview?.remove(); setDrop(null); dragged.current = null;
          document.body.classList.remove('tako-dragging-grabbing');
        };
        const move = (e: PointerEvent) => {
          if (e.pointerId !== pointerId) return;
          if (!started) {
            if (Math.hypot(e.clientX-startX,e.clientY-startY) < 6) return;
            started = true; dragged.current = sourceId;
            preview = document.createElement('div'); preview.className = 'workspace-tab-drag-preview';
            preview.style.width = `${bounds.width}px`; preview.style.height = `${bounds.height}px`;
            const icon = tab.querySelector('[data-tab-drag-icon]'); if (icon) preview.appendChild(icon.cloneNode(true));
            const text = document.createElement('span'); text.className = 'workspace-tab-drag-preview-label'; text.textContent = tab.querySelector('[data-tab-drag-label]')?.textContent || ''; preview.appendChild(text);
            const color = tab.querySelector('[data-tab-drag-color]'); if (color) preview.appendChild(color.cloneNode(true));
            document.body.appendChild(preview); document.body.classList.add('tako-dragging-grabbing');
          }
          e.preventDefault();
          preview!.style.transform = `translate(${e.clientX-offsetX}px, ${e.clientY-offsetY}px)`;
          const hit = document.elementFromPoint(e.clientX,e.clientY);
          const destination = targetTab(hit);
          let nextInsertion: typeof insertion = null;
          if (destination && destination.parentElement === scroller.current && destination.dataset.tabId !== sourceId && !destination.hasAttribute('data-pinned')) {
            const rect = destination.getBoundingClientRect(); nextInsertion = {id:destination.dataset.tabId!,after:e.clientX > rect.left + rect.width/2};
          }
          if (insertion?.id !== nextInsertion?.id || insertion?.after !== nextInsertion?.after) {
            insertion = nextInsertion; setDrop(insertion);
          }
          notify('move',e.clientX,e.clientY);
        };
        const up = (e: PointerEvent) => {
          if (e.pointerId !== pointerId) return;
          if (started) {
            if (insertion) {
              const next = ids.filter(id => id !== sourceId); next.splice(next.indexOf(insertion.id)+Number(insertion.after),0,sourceId);
              setSaved({workspace,ids:next});
              try {const all=JSON.parse(localStorage.getItem(ORDER_KEY)||'{}');localStorage.setItem(ORDER_KEY,JSON.stringify({...all,[workspace]:next}));} catch {}
            } else notify('drop',e.clientX,e.clientY);
            const stopClick = (click: MouseEvent) => {click.preventDefault();click.stopPropagation();};
            document.addEventListener('click',stopClick,{capture:true,once:true}); setTimeout(()=>document.removeEventListener('click',stopClick,true),0);
          }
          notify('end',e.clientX,e.clientY); cleanup();
        };
        const cancel = () => { if (started) notify('end',0,0); cleanup(); };
        const keydown = (e: KeyboardEvent) => {if(e.key==='Escape') cancel();};
        document.addEventListener('pointermove',move,{passive:false}); document.addEventListener('pointerup',up);
        document.addEventListener('pointercancel',cancel); window.addEventListener('blur',cancel); document.addEventListener('keydown',keydown);
      }}
    >
      {sorted.map((tab) => React.cloneElement(tab as React.ReactElement<Record<string, unknown>>, {
        draggable: false,
        'data-tab-drop': drop && drop.id === tab.props['data-tab-id'] ? drop.after ? 'after' : 'before' : undefined,
      }))}
    </div>
    {hasOverflow && <button type="button" aria-label="Scroll tabs right" disabled={!overflow.right} className="workspace-tab-scroll" onClick={() => scroll(1)}><ChevronRight className="size-3.5" /></button>}
    </div>
    {actions}
  </div>;
}
