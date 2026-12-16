import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, MoreHorizontal } from 'lucide-react';
import { TakoTooltip } from '../TakoTooltip';
import { useTranslation } from '../../i18n';

export type InspectorBarPosition = 'top' | 'side';
export type InspectorActivityItem = { id: string; label: string; icon: React.ReactNode; status?: 'success' | 'failure' | 'pending' | 'cancelled' };
export function loadInspectorBarPosition(): InspectorBarPosition {
  try { return localStorage.getItem('tako_right_inspector_position_v1') === 'side' ? 'side' : 'top'; } catch { return 'top'; }
}

export function InspectorActivityBar({ items, activeId, position, onSelect, onReorder, onReset, onPositionChange }: {
  items: InspectorActivityItem[]; activeId: string; position: InspectorBarPosition;
  onSelect: (id: string) => void; onReorder: (source: string, target: string) => void;
  onReset: () => void; onPositionChange?: (position: InspectorBarPosition) => void;
}) {
  const { t } = useTranslation();
  const nativeChrome = Boolean(window.takoDesktop);
  const strip = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id?: string; overflow?: boolean } | null>(null);
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    setWidth(node.clientWidth); observer.observe(node);
    return () => observer.disconnect();
  }, [position]);
  const capacity = position === 'side' || !width || items.length * 36 <= width ? items.length : Math.max(1, Math.floor((width - 32) / 36));
  const visibleIds = new Set(items.slice(0, capacity).map(item => item.id));
  if (!visibleIds.has(activeId) && items.some(item => item.id === activeId)) {
    visibleIds.delete([...visibleIds].at(-1)!); visibleIds.add(activeId);
  }
  const shown = items.filter(item => visibleIds.has(item.id));
  const overflow = items.filter(item => !visibleIds.has(item.id));
  const close = (restore = false) => { setMenu(null); if (restore) previousFocus.current?.focus({ preventScroll: true }); };
  const open = (event: React.MouseEvent<HTMLElement>, id?: string, more = false) => {
    event.preventDefault(); event.stopPropagation(); previousFocus.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: more ? rect.right - 220 : event.clientX || rect.left, y: more ? rect.bottom : event.clientY || rect.bottom, id, overflow: more });
  };
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    menuRef.current.style.left = `${Math.max(8, Math.min(menu.x, innerWidth - rect.width - 8))}px`;
    menuRef.current.style.top = `${Math.max(8, Math.min(menu.y, innerHeight - rect.height - 8))}px`;
    menuRef.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const pointer = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) close(); };
    const dismiss = () => close();
    document.addEventListener('pointerdown', pointer); window.addEventListener('resize', dismiss);
    return () => { document.removeEventListener('pointerdown', pointer); window.removeEventListener('resize', dismiss); };
  }, [menu]);
  const move = (offset: number) => {
    const index = items.findIndex(item => item.id === menu?.id);
    if (index >= 0 && items[index + offset]) onReorder(items[index].id, items[index + offset].id);
    close(true);
  };
  return <>
    <div ref={strip} className="inspector-activity-bar" data-native-chrome={nativeChrome || undefined} data-position={position} role="tablist" aria-label={t('inspector.sidebarTabs', 'Sidebar tabs')} aria-orientation={position === 'side' ? 'vertical' : 'horizontal'} onContextMenu={event => open(event)} onKeyDown={event => {
      const node = (event.target as HTMLElement).closest<HTMLElement>('[data-inspector-tab]');
      const index = shown.findIndex(item => item.id === node?.dataset.inspectorTab);
      const backwards = position === 'side' ? event.key === 'ArrowUp' : event.key === 'ArrowLeft';
      const forwards = position === 'side' ? event.key === 'ArrowDown' : event.key === 'ArrowRight';
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); previousFocus.current = node;
        setMenu({ x: rect.left, y: rect.bottom, id: node?.dataset.inspectorTab }); return;
      }
      if (!backwards && !forwards && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      if (event.altKey && event.shiftKey && index >= 0) {
        const target = shown[index + (backwards ? -1 : 1)]; if (target) onReorder(shown[index].id, target.id); return;
      }
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? shown.length - 1 : (index + (backwards ? -1 : 1) + shown.length) % shown.length;
      const item = shown[next]; if (item) { onSelect(item.id); strip.current?.querySelector<HTMLButtonElement>(`[data-inspector-tab="${item.id}"]`)?.focus(); }
    }}>
      {shown.map(item => <TakoTooltip key={item.id} content={item.label} side={position === 'side' ? 'left' : 'bottom'}><button type="button" role="tab" id={`inspector-tab-${item.id}`} aria-controls={`inspector-panel-${item.id}`} aria-selected={activeId === item.id} aria-label={item.label} tabIndex={activeId === item.id ? 0 : -1} data-inspector-tab={item.id} data-drop={dropId === item.id || undefined} className="inspector-activity-button" draggable onPointerDown={event => { if (event.pointerType === 'mouse' && event.button === 0) event.preventDefault(); }} onClick={event => { onSelect(item.id); if (event.detail === 0) event.currentTarget.focus(); }} onContextMenu={event => open(event, item.id)} onDragStart={event => { setDragging(item.id); event.dataTransfer.setData('application/x-tako-inspector-tab', item.id); event.dataTransfer.effectAllowed = 'move'; }} onDragOver={event => { if (dragging) { event.preventDefault(); setDropId(item.id); } }} onDrop={event => { event.preventDefault(); if (dragging) onReorder(dragging, item.id); setDropId(null); setDragging(null); }} onDragEnd={() => { setDragging(null); setDropId(null); }}><span className="inspector-activity-pill">{item.icon}</span>{item.status && <span aria-label={item.status} className={`inspector-check-dot is-${item.status}`} />}</button></TakoTooltip>)}
      {overflow.length > 0 && <button className="inspector-activity-more" type="button" aria-label={t('inspector.moreSidebarTabs', 'More sidebar tabs')} aria-haspopup="menu" aria-expanded={Boolean(menu?.overflow)} onClick={event => open(event, undefined, true)}><MoreHorizontal size={16} /></button>}
    </div>
    {menu && createPortal(<div ref={menuRef} role="menu" aria-label={t('inspector.sidebarTabOptions', 'Sidebar tab options')} className="inspector-activity-menu tako-menu" style={{ left: menu.x, top: menu.y }} onKeyDown={event => {
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); close(true); }
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { event.preventDefault(); buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus(); }
    }}>
      {menu.overflow && overflow.map(item => <button key={item.id} role="menuitem" onClick={() => { onSelect(item.id); close(true); }}>{item.icon}<span>{item.label}</span>{activeId === item.id && <Check size={14} />}</button>)}
      {menu.id && <><button role="menuitem" disabled={items[0]?.id === menu.id} onClick={() => move(-1)}>{position === 'top' ? t('inspector.moveLeft', 'Move left') : t('inspector.moveUp', 'Move up')}</button><button role="menuitem" disabled={items.at(-1)?.id === menu.id} onClick={() => move(1)}>{position === 'top' ? t('inspector.moveRight', 'Move right') : t('inspector.moveDown', 'Move down')}</button><div role="separator" /></>}
      <button role="menuitem" onClick={() => { onReset(); close(true); }}>{t('inspector.resetTabOrder', 'Reset tab order')}</button>
      {onPositionChange && <><div role="separator" /><div className="inspector-menu-label">{t('inspector.activityBarPosition', 'Activity Bar Position')}</div>{(['top', 'side'] as const).map(value => <button key={value} role="menuitemradio" aria-checked={position === value} onClick={() => { onPositionChange(value); close(); }}>{position === value ? <Check size={14} /> : <span className="size-3.5" />}<span>{value === 'top' ? t('inspector.positionTop', 'Top') : t('inspector.positionSide', 'Side')}</span></button>)}</>}
    </div>, document.body)}
  </>;
}
