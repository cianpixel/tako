import React, { useMemo } from 'react';
import { ExternalLink, FileText, FolderOpen } from 'lucide-react';
import { api } from '../../api/client';
import { splitPathDisplay } from './syntax';

export interface PdfPreviewSurfaceProps {
  cwd: string;
  filePath: string;
  src?: string;
}

export const PdfPreviewSurface: React.FC<PdfPreviewSurfaceProps> = ({ cwd, filePath, src }) => {
  const rawUrl = useMemo(() => src || api.workspaceFileRawUrl(cwd, filePath), [cwd, filePath, src]);
  const viewerUrl = useMemo(() => `${rawUrl}#view=FitH`, [rawUrl]);
  const { fileName } = useMemo(() => splitPathDisplay(filePath), [filePath]);

  const openExternal = () => {
    void api.workspaceDesktopAction(cwd, [filePath], 'open').catch(() => {});
  };

  const revealInExplorer = () => {
    void api.workspaceReveal(cwd, filePath).catch(() => {});
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414]">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-[#d4d4d8]">
            PDF
          </span>
          <span className="truncate text-[#8a8a8a]">{fileName}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <a
            href={rawUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open PDF in browser tab"
            className="h-6 px-2 inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] text-[11px] text-[#d4d4d8]"
          >
            <ExternalLink className="w-3 h-3" />
            <span>New Tab</span>
          </a>
          <button
            type="button"
            onClick={openExternal}
            title="Open in default PDF reader"
            className="h-6 px-2 inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] text-[11px] text-[#d4d4d8] cursor-pointer"
          >
            <ExternalLink className="w-3 h-3" />
            <span>Open App</span>
          </button>
          <button
            type="button"
            onClick={revealInExplorer}
            title="Reveal in File Explorer"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] text-[#a3a3a3] hover:text-[#f0f0f0] cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <iframe
        key={viewerUrl}
        src={viewerUrl}
        title={fileName || 'PDF Preview'}
        className="flex-1 w-full h-full border-0 bg-[#1a1a1a]"
      />
    </div>
  );
};
