import React, { useLayoutEffect, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { ResolvedTerminalLink } from '../utils/terminalLinkProvider';
import { api } from '../api/client';
import { p2pSession } from '../p2p/p2pSession';
import { loadSettings, saveSettings } from '../utils/settings';
import { safeTerminalURL } from '../utils/terminalLinks';

export type TerminalFileOpen = (
  cwd: string,
  path: string,
  opts?: {
    line?: number;
    column?: number;
    preview?: boolean;
    splitRight?: boolean;
  },
) => void;
export type TerminalLinkRequest = {
  link: ResolvedTerminalLink;
  x: number;
  y: number;
};

export function openTerminalURL(target: string) {
  const safe = safeTerminalURL(target);
  if (!safe) return;
  const runtime = (
    window as unknown as {
      runtime?: { BrowserOpenURL?: (url: string) => void };
    }
  ).runtime;
  if (runtime?.BrowserOpenURL) runtime.BrowserOpenURL(safe);
  else window.open(safe, '_blank', 'noopener,noreferrer');
}

export function TerminalLinkMenu({
  request,
  onClose,
  onOpenFile,
  onOpenFolder,
  focusTerminal,
}: {
  request: TerminalLinkRequest;
  onClose: () => void;
  onOpenFile?: TerminalFileOpen;
  onOpenFolder?: (path: string) => void;
  focusTerminal: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const { link } = request;
  const remote = p2pSession.isActive() || !(window as unknown as { runtime?: unknown }).runtime;
  const close = () => {
    onClose();
    focusTerminal();
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.left = `${Math.max(10, Math.min(request.x, innerWidth - el.offsetWidth - 10))}px`;
    el.style.top = `${Math.max(10, Math.min(request.y, innerHeight - el.offsetHeight - 28))}px`;
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [request, error]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const resize = () => onClose();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        focusTerminal();
      }
    };
    const scroll = (event: Event) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', resize);
    document.addEventListener('scroll', scroll, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keydown, true);
      window.removeEventListener('resize', resize);
      document.removeEventListener('scroll', scroll, true);
    };
  }, [onClose]);
  const action = (run: () => void | Promise<unknown>) => {
    try {
      const result = run();
      if (result instanceof Promise)
        void result.then(onClose).catch((e) => setError(String(e.message || e)));
      else onClose();
    } catch (e) {
      setError(String(e));
    }
  };
  const fileOpen = (splitRight = false) => {
    if (link.cwd && link.path && onOpenFile)
      onOpenFile(link.cwd, link.path, {
        line: link.line,
        column: link.column,
        preview: false,
        splitRight,
      });
  };
  const destination = link.absolutePath || link.target;
  const row = (
    label: string,
    run: () => void | Promise<unknown>,
    shortcut?: string,
    disabled = false,
  ) => (
    <button
      key={label}
      role="menuitem"
      disabled={disabled}
      onClick={() => action(run)}
      className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-white/10 disabled:opacity-40"
    >
      <span>{label}</span>
      {shortcut && <span className="text-[10px] text-[#8c8c94]">{shortcut}</span>}
    </button>
  );
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="Terminal link actions"
      className="fixed z-[100] w-80 max-w-[calc(100vw-20px)] max-h-[calc(100dvh-38px)] overflow-y-auto rounded-xl tako-menu p-1.5 text-[#e5e5e5]"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const items = Array.from(
            ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          );
          const i = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
        }
      }}
    >
      <div className="break-all px-2.5 py-2 text-[11px] text-[#a1a1aa] max-h-24 overflow-auto">
        {destination}
        {link.line ? `:${link.line}${link.column ? `:${link.column}` : ''}` : ''}
      </div>
      <div role="separator" className="my-1 border-t border-white/10" />
      {link.kind === 'url' ? (
        <>
          {row(
            remote ? 'Open in browser' : 'System Browser',
            () => openTerminalURL(link.target),
            `${mod}+Click`,
          )}
          {remote &&
            row('Open in new tab', () => {
              const safe = safeTerminalURL(link.target);
              if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
            })}
        </>
      ) : (
        <>
          {!link.directory && row('Open file', () => fileOpen(), `${mod}+Click`, !onOpenFile)}
          {!link.directory && row('Open to the side', () => fileOpen(true), undefined, !onOpenFile)}
          {link.directory &&
            row(
              'Open in Tako Explorer',
              () => onOpenFolder?.(destination),
              `${mod}+Click`,
              !onOpenFolder,
            )}
          {link.cwd &&
            link.path &&
            !remote &&
            row(
              link.directory ? 'Open folder' : 'Open with default app',
              () => api.workspaceDesktopAction(link.cwd!, [link.path!], 'open'),
              `Shift+${mod}+Click`,
            )}
          {link.cwd &&
            link.path &&
            !remote &&
            row('Reveal in File Explorer', () => api.workspaceReveal(link.cwd!, link.path!))}
          {!link.directory &&
            link.cwd &&
            link.path &&
            remote &&
            row('Download file', () => {
              const a = document.createElement('a');
              a.href = api.workspaceFileRawUrl(link.cwd!, link.path!);
              a.download = link.path!.split('/').pop() || 'file';
              a.click();
            })}
        </>
      )}
      <button
        role="menuitem"
        className="w-full rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-white/10"
        onClick={() => {
          void navigator.clipboard
            .writeText(destination)
            .then(() => setCopied(true))
            .catch((e) => setError(String(e)));
        }}
      >
        {copied ? 'Copied' : link.kind === 'url' ? 'Copy link' : 'Copy file path'}
      </button>
      <div role="separator" className="my-1 border-t border-white/10" />
      <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] text-[#a1a1aa]">
        Plain click
        <select
          aria-label="Terminal link click behavior"
          defaultValue={loadSettings().terminalLinkClickBehavior}
          onChange={(e) =>
            saveSettings({
              terminalLinkClickBehavior: e.target.value as 'actions' | 'open' | 'none',
            })
          }
          className="rounded bg-[#282828] p-1 text-[#e5e5e5]"
        >
          <option value="actions">Show actions</option>
          <option value="open">Open directly</option>
          <option value="none">Leave to terminal</option>
        </select>
      </label>
      {error && (
        <div role="alert" className="break-words px-2.5 py-2 text-xs text-red-400">
          {error}
        </div>
      )}
    </div>,
    document.body,
  );
}
