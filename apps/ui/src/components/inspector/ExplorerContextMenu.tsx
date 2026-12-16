import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis } from 'lucide-react';
import type { WorkspaceTreeEntry } from '../../api/client';
import { useTranslation } from '../../i18n';
import { useInspectorActive } from './InspectorActivity';

export type ExplorerMenuTarget = {
  entry: WorkspaceTreeEntry | null;
  x: number;
  y: number;
  anchor: HTMLElement;
};

export type ExplorerMenuItem = {
  id: string;
  label: string;
  icon: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  run: () => void;
};

export function ExplorerEntryRow({ entry, onMenu, children, ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    entry: WorkspaceTreeEntry;
    onMenu: (target: ExplorerMenuTarget) => void;
  }) {
  const { t } = useTranslation();
  const open = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const anchor = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : event.currentTarget.querySelector('button') ?? event.currentTarget;
    onMenu({ entry, x: event.clientX || rect.left, y: event.clientY || rect.bottom, anchor });
  };
  return (
    <div className="group relative" onContextMenu={open}>
      <button {...props} className={`${props.className ?? ''} !pr-8`}>{children}</button>
      <button
        type="button"
        aria-label={t('explorer.fileActions', 'Actions for {{name}}', { name: entry.name })}
        onClick={open}
        className="absolute inset-y-0 right-0 flex w-7 items-center justify-center rounded-sm text-[#acacac] hover:bg-white/[0.08] hover:text-white md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
      >
        <Ellipsis aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}

export function ExplorerContextMenu({ target, items, onClose }: {
  target: ExplorerMenuTarget;
  items: ExplorerMenuItem[];
  onClose: () => void;
}) {
  const active = useInspectorActive();
  const ref = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState({ x: target.x, y: target.y });
  useLayoutEffect(() => {
    if (!active) return;
    const menu = ref.current;
    if (!menu) return;
    // Measure layout size; the entrance animation temporarily scales the visual bounds.
    setPoint({ x: Math.max(8, Math.min(target.x, window.innerWidth - menu.offsetWidth - 8)), y: Math.max(8, Math.min(target.y, window.innerHeight - menu.offsetHeight - 8)) });
    ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [target, active]);
  useEffect(() => {
    if (!active) { onClose(); return; }
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const scroll = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, active]);
  if (!active) return null;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={target.entry?.name ?? 'Files'}
      className="tako-menu-enter fixed z-[100] max-h-[calc(100dvh-16px)] w-52 max-w-[calc(100vw-16px)] overflow-x-hidden overflow-y-auto rounded-[12px] border border-white/[0.09] bg-[#171717] p-[6px] text-[13px] leading-4 text-[#f0f0f0] shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
      style={{ left: point.x, top: point.y }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault();
          target.anchor.focus({ preventScroll: true });
          onClose();
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }
      }}
    >
      {items.map(item => (
        <React.Fragment key={item.id}>
          {item.separator && <div role="separator" className="-mx-[6px] my-[6px] h-px bg-white/10" />}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => { target.anchor.focus({ preventScroll: true }); onClose(); item.run(); }}
            className={`flex w-full cursor-default items-center gap-2 rounded-md px-2.5 py-[5px] text-left text-[13px] leading-4 font-normal select-none disabled:opacity-40 disabled:pointer-events-none hover:bg-white/[0.14] focus:bg-white/[0.14] focus:outline-none ${item.danger ? 'text-[#ff6568] hover:bg-[#ff6568]/20 focus:bg-[#ff6568]/20 [&_svg]:text-current' : 'text-[#f0f0f0] [&_svg]:text-[#acacac]'}`}
          >
            <span aria-hidden="true" className="flex shrink-0 items-center justify-center [&>svg]:size-[15px] [&>svg]:stroke-[1.5]">{item.icon}</span>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.shortcut && <span className="ml-auto shrink-0 pl-4 text-xs text-[#acacac]">{item.shortcut}</span>}
          </button>
        </React.Fragment>
      ))}
    </div>, document.body,
  );
}
