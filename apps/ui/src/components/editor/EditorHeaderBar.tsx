import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FolderOpen,
  MoreHorizontal,
  Space,
  WrapText,
} from 'lucide-react';
import { api } from '../../api/client';
import { splitPathDisplay } from './syntax';

export interface EditorHeaderBarProps {
  cwd: string;
  filePath: string;
  wordWrap: boolean;
  onToggleWordWrap: () => void;
  showWhitespace: boolean;
  onToggleShowWhitespace: () => void;
  leftExtra?: React.ReactNode;
  rightControls?: React.ReactNode;
}

export const EditorHeaderBar: React.FC<EditorHeaderBarProps> = ({
  cwd,
  filePath,
  wordWrap,
  onToggleWordWrap,
  showWhitespace,
  onToggleShowWhitespace,
  leftExtra,
  rightControls,
}) => {
  const [copiedToast, setCopiedToast] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const { prefix, fileName } = splitPathDisplay(filePath);
  const windowsPath = /^[A-Za-z]:[\\/]|^\\\\/.test(cwd);
  const separator = windowsPath ? '\\' : '/';
  const fullPath = cwd ? `${cwd.replace(/[\\/]+$/, '')}${separator}${filePath.replace(/[\\/]/g, separator)}` : filePath;

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedToast(true);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setCopiedToast(false), 1500);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  return (
    <div className="min-h-[32px] h-[32px] px-3.5 flex items-center justify-between gap-2 bg-[#1a1a1a] border-b border-white/[0.08] shrink-0 select-none">
      {/* Left: Click-to-copy monospace path */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          onClick={() => copyText(filePath)}
          title={`${fullPath}\nClick to copy relative path`}
          className="group flex items-center min-w-0 max-w-full font-mono text-[12px] leading-[1.2] text-[#a3a3a3] hover:text-[#f0f0f0] transition-colors cursor-pointer"
        >
          {prefix && <span className="truncate opacity-75 group-hover:opacity-100">{prefix}</span>}
          <span className="shrink-0 font-medium text-[#e5e5e5]">{fileName || filePath}</span>
        </button>

        {copiedToast && (
          <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.1] px-2 py-0.5 text-[11px] text-[#e5e5e5] shrink-0">
            <Check className="w-3 h-3 text-emerald-400" />
            Copied
          </span>
        )}

        {leftExtra}
      </div>

      {/* Right: Mode & Navigation controls + More actions */}
      <div className="flex items-center gap-1 shrink-0">
        {rightControls}

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            title="More actions"
            className="h-6 w-6 inline-flex items-center justify-center rounded text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          {menuOpen && (
            <div className="absolute right-0 top-7 z-50 w-52 rounded-md border border-white/[0.12] bg-[#222222] py-1 shadow-xl text-[12px] text-[#e5e5e5]">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void api.workspaceReveal(cwd, filePath).catch(() => {});
                }}
                className="w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#a3a3a3]" />
                <span>Reveal in File Explorer</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  copyText(fullPath);
                }}
                className="w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-[#a3a3a3]" />
                <span>Copy Path</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  copyText(filePath);
                }}
                className="w-full px-2.5 py-1.5 flex items-center gap-2 hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-[#a3a3a3]" />
                <span>Copy Relative Path</span>
              </button>
              <div className="my-1 border-t border-white/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleWordWrap();
                }}
                className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <WrapText className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>Word Wrap</span>
                </span>
                <span className="text-[11px] text-[#a3a3a3]">{wordWrap ? 'On' : 'Off'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleShowWhitespace();
                }}
                className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Space className="w-3.5 h-3.5 text-[#a3a3a3]" />
                  <span>Show Whitespace</span>
                </span>
                <span className="text-[11px] text-[#a3a3a3]">{showWhitespace ? 'On' : 'Off'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
