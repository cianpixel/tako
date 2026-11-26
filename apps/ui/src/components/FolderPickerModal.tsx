import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { OpenAIIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';
import {
  ArrowUp,
  Check,
  Folder,
  FolderGit2,
  FolderOpen,
  HardDrive,
  Home,
  Monitor,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';

interface FolderPickerModalProps {
  open: boolean;
  title?: string;
  initialPath?: string;
  highlightCodexHome?: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  open,
  title,
  initialPath,
  highlightCodexHome = false,
  onClose,
  onSelect,
}) => {
  const { t } = useTranslation();
  const effectiveTitle = title || t('folderPicker.defaultTitle', 'Select Folder');
  const [currentPath, setCurrentPath] = useState<string>(initialPath || '');
  const [pathInput, setPathInput] = useState<string>(initialPath || '');
  const [filter, setFilter] = useState<string>('');

  const dirsQ = useQuery({
    queryKey: ['fs-dirs', currentPath],
    queryFn: () => api.listDirs(currentPath || undefined),
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setCurrentPath(initialPath || '');
      setPathInput(initialPath || '');
      setFilter('');
    }
  }, [open, initialPath]);

  useEffect(() => {
    if (dirsQ.data?.current_path) {
      setPathInput(dirsQ.data.current_path);
    }
  }, [dirsQ.data?.current_path]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const listing = dirsQ.data;
  const items = (listing?.items ?? []).filter((it) =>
    !filter.trim() ? true : it.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  // Put Codex homes or Git repos at the top when relevant
  const sortedItems = [...items].sort((a, b) => {
    if (highlightCodexHome) {
      if (a.is_codex_home !== b.is_codex_home) return a.is_codex_home ? -1 : 1;
    } else {
      if (a.is_git_repo !== b.is_git_repo) return a.is_git_repo ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  const handleGoToInput = (e: React.FormEvent) => {
    e.preventDefault();
    if (pathInput.trim()) {
      setCurrentPath(pathInput.trim());
      setFilter('');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center orca-backdrop p-3"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[10px] orca-dialog flex flex-col overflow-hidden text-xs select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-[#e4e4e7]" />
            <span className="font-semibold text-[#f4f4f5] text-[13px]">{effectiveTitle}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Shortcuts Bar (Home, Desktop, Drives) */}
        <div className="px-3.5 py-2 border-b border-white/[0.07] bg-[#111114] flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {listing?.home_path && (
            <button
              type="button"
              onClick={() => {
                setCurrentPath(listing.home_path);
                setFilter('');
              }}
              className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
                listing.current_path === listing.home_path
                  ? 'bg-[#252529] text-[#f4f4f5] border border-white/[0.12]'
                  : 'bg-white/[0.04] hover:bg-white/[0.08] text-[#c4c4c4]'
              }`}
            >
              <Home className="w-3 h-3 text-[#a1a1aa]" />
              <span>Home</span>
            </button>
          )}
          {listing?.desktop_path && (
            <button
              type="button"
              onClick={() => {
                setCurrentPath(listing.desktop_path);
                setFilter('');
              }}
              className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
                listing.current_path === listing.desktop_path
                  ? 'bg-[#252529] text-[#f4f4f5] border border-white/[0.12]'
                  : 'bg-white/[0.04] hover:bg-white/[0.08] text-[#c4c4c4]'
              }`}
            >
              <Monitor className="w-3 h-3 text-[#a1a1aa]" />
              <span>Desktop</span>
            </button>
          )}
          {(listing?.drives ?? []).map((drv) => (
            <button
              key={drv}
              type="button"
              onClick={() => {
                setCurrentPath(drv);
                setFilter('');
              }}
              className={`px-2 py-1 rounded-md text-[11px] font-mono flex items-center gap-1 shrink-0 cursor-pointer ${
                listing?.current_path === drv
                  ? 'bg-[#252529] text-[#f4f4f5] border border-white/[0.12]'
                  : 'bg-white/[0.04] hover:bg-white/[0.08] text-[#c4c4c4]'
              }`}
            >
              <HardDrive className="w-3 h-3 text-[#8a8a90]" />
              <span>{drv}</span>
            </button>
          ))}
        </div>

        {/* Current Path Input & Up Button */}
        <div className="p-3 border-b border-white/[0.07] space-y-2 bg-[#141416]">
          <form onSubmit={handleGoToInput} className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!listing?.parent_path}
              onClick={() => {
                if (listing?.parent_path) {
                  setCurrentPath(listing.parent_path);
                  setFilter('');
                }
              }}
              title={t('folderPicker.upTooltip', 'Up to parent directory')}
              className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-35 border border-white/[0.08] text-[#e4e4e7] shrink-0 cursor-pointer"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <input
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={t('folderPicker.pathPlaceholder', 'Enter folder path...')}
              spellCheck={false}
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#0a0a0c] border border-white/[0.09] font-mono text-[11px] text-[#f4f4f5] focus:outline-none focus:border-white/[0.25]"
            />
            <button
              type="submit"
              className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-[11px] text-[#e4e4e7] shrink-0 cursor-pointer"
            >
              {t('folderPicker.goBtn', 'Go')}
            </button>
          </form>

          {/* Filter folders in current directory */}
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#73737a] absolute left-2.5 pointer-events-none" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('folderPicker.filterPlaceholder', 'Filter subfolders...')}
              className="w-full pl-8 pr-2.5 py-1 rounded-lg bg-[#0e0e10] border border-white/[0.07] text-[11px] text-[#e4e4e7] placeholder:text-[#636369] focus:outline-none focus:border-white/[0.2]"
            />
          </div>
        </div>

        {/* Directory List */}
        <div className="h-64 overflow-y-auto p-2 space-y-0.5 bg-[#0e0e10]">
          {dirsQ.isLoading ? (
            <div className="h-full flex items-center justify-center text-[#8a8a90] gap-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>{t('folderPicker.loading', 'Reading directory…')}</span>
            </div>
          ) : sortedItems.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-[#73737a] gap-1">
              <span>{t('folderPicker.empty', 'No subfolders found')}</span>
              {listing?.is_codex_home && (
                <span className="text-[11px] text-emerald-400">
                  {t('folderPicker.validCodexHomeHint', 'Valid CODEX_HOME directory — click "Select this folder" below')}
                </span>
              )}
            </div>
          ) : (
            sortedItems.map((it) => (
              <div
                key={it.path}
                onClick={() => {
                  setCurrentPath(it.path);
                  setFilter('');
                }}
                className="group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.07] text-[#e4e4e7] cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {it.is_codex_home ? (
                    <OpenAIIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : it.is_git_repo ? (
                    <FolderGit2 className="w-3.5 h-3.5 text-[#d4d4d8] shrink-0" />
                  ) : (
                    <Folder className="w-3.5 h-3.5 text-[#8a8a90] shrink-0" />
                  )}
                  <span className="truncate font-mono text-[11px]">{it.name}</span>
                  {it.is_codex_home && (
                    <span className="px-1.5 py-0.2 rounded text-[9px] font-sans font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                      CODEX_HOME
                    </span>
                  )}
                  {!it.is_codex_home && it.is_git_repo && (
                    <span className="px-1.5 py-0.2 rounded text-[9px] font-sans bg-white/[0.06] text-[#a1a1aa] border border-white/[0.08] shrink-0">
                      Git Repo
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(it.path);
                    onClose();
                  }}
                  className="opacity-0 group-hover:opacity-100 px-2 py-0.5 rounded bg-[#f0f0f0] hover:bg-white text-[#09090b] text-[10px] font-semibold shrink-0 cursor-pointer transition-opacity"
                >
                  {t('common.select', 'Select')}
                </button>
              </div>
            ))
          )}
        </div>

        {/* Footer: Select Current Folder */}
        <div className="px-4 py-3 border-t border-white/[0.08] bg-[#101012] flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] text-[#8a8a90] flex items-center gap-1.5">
              <span>{t('folderPicker.currentLabel', 'Current:')}</span>
              {listing?.is_codex_home && (
                <span className="text-emerald-400 font-medium flex items-center gap-0.5">
                  <Check className="w-3 h-3" /> {t('folderPicker.hasAuthSessions', 'Contains auth.json / sessions')}
                </span>
              )}
              {listing?.is_git_repo && (
                <span className="text-[#d4d4d8] font-medium flex items-center gap-0.5">
                  <Check className="w-3 h-3" /> Git Repository
                </span>
              )}
            </div>
            <div className="font-mono text-[11px] text-[#e4e4e7] truncate" title={listing?.current_path || pathInput}>
              {listing?.current_path || pathInput}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-2.5 py-1.5 rounded-lg text-[11px] text-[#9e9e9e] hover:text-[#f0f0f0] hover:bg-white/[0.05] cursor-pointer"
            >
              {t('common.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={() => {
                const chosen = listing?.current_path || pathInput.trim();
                if (chosen) {
                  onSelect(chosen);
                  onClose();
                }
              }}
              className="px-3.5 py-1.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#09090b] text-[11px] font-semibold cursor-pointer"
            >
              {t('folderPicker.selectThisFolder', 'Select this folder')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
