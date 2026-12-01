import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis } from 'lucide-react';
import type { WorkspaceTreeEntry } from '../../api/client';
import { useTranslation } from '../../i18n';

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
  const ref = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState({ x: target.x, y: target.y });
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    // Measure layout size; the entrance animation temporarily scales the visual bounds.
    setPoint({ x: Math.max(8, Math.min(target.x, window.innerWidth - menu.offsetWidth - 8)), y: Math.max(8, Math.min(target.y, window.innerHeight - menu.offsetHeight - 8)) });
    ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [target]);
  useEffect(() => {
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
  }, [onClose]);
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={target.entry?.name ?? 'Files'}
      className="tako-menu fixed z-[100] max-h-[calc(100dvh-16px)] w-60 max-w-[calc(100vw-16px)] overflow-y-auto rounded-[10px] p-1 text-xs text-[#e5e5e5]"
      style={{ left: point.x, top: point.y }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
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
          {item.separator && <div role="separator" className="mx-1 my-1 h-px bg-white/[0.08]" />}
          <button
            type="button"
            role="menuitem"
            onClick={() => { target.anchor.focus({ preventScroll: true }); onClose(); item.run(); }}
            className={`flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/[0.08] focus:bg-white/[0.08] focus:outline-none ${item.danger ? 'text-rose-400' : ''}`}
          >
            <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5">{item.icon}</span>
            <span className="flex-1">{item.label}</span>
            {item.shortcut && <span className="ml-3 text-[10px] text-[#737373]">{item.shortcut}</span>}
          </button>
        </React.Fragment>
      ))}
    </div>, document.body,
  );
}
