import React, { useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';

interface SingleImageCardProps {
  src: string;
  label?: string;
  zoom: number;
}

const SingleImageCard: React.FC<SingleImageCardProps> = ({ src, label, zoom }) => {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);

  return (
    <div className="flex flex-col h-full min-h-0 border border-white/[0.08] rounded-md overflow-hidden bg-[#141414]">
      {label && (
        <div className="px-3 py-1.5 text-[11px] font-medium text-[#a3a3a3] bg-[#1c1c1c] border-b border-white/[0.08] flex items-center justify-between">
          <span>{label}</span>
          {dims && (
            <span className="font-mono text-[10px] text-[#737373]">
              {dims.w} × {dims.h}
            </span>
          )}
        </div>
      )}
      <div
        className="flex-1 overflow-auto flex items-center justify-center p-6"
        style={{
          backgroundImage:
            'linear-gradient(45deg, #1b1b1b 25%, transparent 25%), linear-gradient(-45deg, #1b1b1b 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1b1b1b 75%), linear-gradient(-45deg, transparent 75%, #1b1b1b 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
        }}
      >
        {failed ? (
          <div className="text-xs text-[#737373]">Image not available</div>
        ) : (
          <img
            src={src}
            alt={label || 'preview'}
            onLoad={(e) => {
              const img = e.currentTarget;
              setDims({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            onError={() => setFailed(true)}
            style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
            className="max-w-full max-h-full object-contain transition-transform duration-150 select-none"
          />
        )}
      </div>
    </div>
  );
};

export interface ImagePreviewSurfaceProps {
  src: string;
  fileSize?: number;
}

export const ImagePreviewSurface: React.FC<ImagePreviewSurfaceProps> = ({ src, fileSize }) => {
  const [zoom, setZoom] = useState(1);

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414]">
      <div className="flex items-center justify-end gap-1.5 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3]">
        {fileSize !== undefined && (
          <span className="mr-auto font-mono text-[11px] text-[#737373]">
            {(fileSize / 1024).toFixed(1)} KB
          </span>
        )}
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
          title="Zoom out"
          className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="w-11 text-center font-mono tabular-nums">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
          title="Zoom in"
          className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          title="Reset zoom"
          className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 p-4">
        <SingleImageCard src={src} zoom={zoom} />
      </div>
    </div>
  );
};

export interface ImageDiffSurfaceProps {
  originalSrc?: string;
  modifiedSrc?: string;
  sideBySide: boolean;
}

export const ImageDiffSurface: React.FC<ImageDiffSurfaceProps> = ({
  originalSrc,
  modifiedSrc,
  sideBySide,
}) => {
  const [zoom, setZoom] = useState(1);

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414]">
      <div className="flex items-center justify-end gap-1.5 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3]">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.25).toFixed(2))))}
          title="Zoom out"
          className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="w-11 text-center font-mono tabular-nums">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
          title="Zoom in"
          className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(1)}
          title="Reset zoom"
          className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>
      <div
        className={`flex-1 min-h-0 overflow-auto p-4 grid gap-4 ${
          sideBySide ? 'grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {originalSrc ? (
          <SingleImageCard src={originalSrc} label="Original" zoom={zoom} />
        ) : (
          <div className="flex items-center justify-center border border-white/[0.08] rounded-md text-xs text-[#737373]">
            Original: (new file)
          </div>
        )}
        {modifiedSrc ? (
          <SingleImageCard src={modifiedSrc} label="Modified" zoom={zoom} />
        ) : (
          <div className="flex items-center justify-center border border-white/[0.08] rounded-md text-xs text-[#737373]">
            Modified: (deleted)
          </div>
        )}
      </div>
    </div>
  );
};
