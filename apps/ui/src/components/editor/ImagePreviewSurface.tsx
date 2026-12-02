import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Grid, Maximize2, Minimize2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { formatFileBytes, isSvgFile } from './syntax';

type BackdropStyle = 'checker' | 'dark' | 'light';

const MIN_SCALE = 0.08;
const MAX_SCALE = 16;

function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));
}

function backdropCss(style: BackdropStyle): React.CSSProperties {
  if (style === 'light') {
    return { backgroundColor: '#e5e5e5' };
  }
  if (style === 'dark') {
    return { backgroundColor: '#121212' };
  }
  return {
    backgroundColor: '#151515',
    backgroundImage:
      'linear-gradient(45deg, #1f1f1f 25%, transparent 25%), linear-gradient(-45deg, #1f1f1f 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1f1f1f 75%), linear-gradient(-45deg, transparent 75%, #1f1f1f 75%)',
    backgroundSize: '16px 16px',
    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
  };
}

function parseSvgIntrinsicDimensions(svgText?: string): { w: number; h: number } | null {
  if (!svgText) return null;
  const tagMatch = svgText.match(/<svg\b[^>]*>/i);
  if (!tagMatch) return null;
  const tag = tagMatch[0];
  const widthAttr = tag.match(/\bwidth\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i);
  const heightAttr = tag.match(/\bheight\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i);
  if (widthAttr && heightAttr) {
    const w = Number(widthAttr[1]);
    const h = Number(heightAttr[1]);
    if (w > 0 && h > 0) return { w, h };
  }
  const viewBoxAttr = tag.match(/\bviewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i);
  if (viewBoxAttr) {
    const w = Number(viewBoxAttr[1]);
    const h = Number(viewBoxAttr[2]);
    if (w > 0 && h > 0) return { w, h };
  }
  return null;
}

interface PanZoomViewportProps {
  src: string;
  alt?: string;
  isSvg?: boolean;
  svgFallbackDims?: { w: number; h: number } | null;
  backdrop: BackdropStyle;
  scaleMode: 'fit' | 'custom';
  customScale: number;
  onEffectiveScaleChange?: (scale: number) => void;
  onDimensionsLoaded?: (dims: { w: number; h: number }) => void;
  onUserZoom: (nextScale: number) => void;
}

const PanZoomViewport: React.FC<PanZoomViewportProps> = ({
  src,
  alt,
  isSvg,
  svgFallbackDims,
  backdrop,
  scaleMode,
  customScale,
  onEffectiveScaleChange,
  onDimensionsLoaded,
  onUserZoom,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    setFailed(false);
    setNaturalDims(null);
    setPan({ x: 0, y: 0 });
  }, [src]);

  useEffect(() => {
    if (scaleMode === 'fit') {
      setPan({ x: 0, y: 0 });
    }
  }, [scaleMode]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      setViewportSize({ w: el.clientWidth, h: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitScale = useMemo(() => {
    if (!naturalDims || viewportSize.w <= 0 || viewportSize.h <= 0) return 1;
    const pad = 40;
    const availW = Math.max(48, viewportSize.w - pad);
    const availH = Math.max(48, viewportSize.h - pad);
    return clampScale(Math.min(1, availW / naturalDims.w, availH / naturalDims.h));
  }, [naturalDims, viewportSize]);

  const effectiveScale = scaleMode === 'fit' ? fitScale : customScale;

  useEffect(() => {
    onEffectiveScaleChange?.(effectiveScale);
  }, [effectiveScale, onEffectiveScaleChange]);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (!naturalDims) return;
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const cursorOffsetX = e.clientX - (rect.left + rect.width / 2);
      const cursorOffsetY = e.clientY - (rect.top + rect.height / 2);

      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextScale = clampScale(effectiveScale * factor);
      const ratio = nextScale / effectiveScale;

      setPan((prev) => ({
        x: cursorOffsetX - (cursorOffsetX - prev.x) * ratio,
        y: cursorOffsetY - (cursorOffsetY - prev.y) * ratio,
      }));
      onUserZoom(nextScale);
    },
    [effectiveScale, naturalDims, onUserZoom],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setPan({
      x: dragRef.current.origX + dx,
      y: dragRef.current.origY + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const renderedW = naturalDims ? Math.max(1, Math.round(naturalDims.w * effectiveScale)) : undefined;
  const renderedH = naturalDims ? Math.max(1, Math.round(naturalDims.h * effectiveScale)) : undefined;

  return (
    <div
      ref={viewportRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={backdropCss(backdrop)}
      className={`relative flex-1 min-h-0 overflow-hidden flex items-center justify-center select-none ${
        dragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
    >
      {failed ? (
        <div className="text-xs text-[#737373]">Image not available</div>
      ) : (
        <img
          src={src}
          alt={alt || 'preview'}
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget;
            let w = img.naturalWidth;
            let h = img.naturalHeight;
            if ((w <= 0 || h <= 0) && svgFallbackDims) {
              w = svgFallbackDims.w;
              h = svgFallbackDims.h;
            }
            if (w <= 0 || h <= 0) {
              w = 512;
              h = 512;
            }
            const dims = { w, h };
            setNaturalDims(dims);
            onDimensionsLoaded?.(dims);
          }}
          onError={() => setFailed(true)}
          style={{
            width: renderedW,
            height: renderedH,
            maxWidth: 'none',
            maxHeight: 'none',
            transform: `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0)`,
            imageRendering: !isSvg && effectiveScale >= 3 ? 'pixelated' : 'auto',
          }}
          className="pointer-events-none shrink-0"
        />
      )}
    </div>
  );
};

export interface ImagePreviewSurfaceProps {
  src: string;
  svgContent?: string;
  filePath?: string;
  fileSize?: number;
}

export const ImagePreviewSurface: React.FC<ImagePreviewSurfaceProps> = ({
  src,
  svgContent,
  filePath,
  fileSize,
}) => {
  const isSvg = Boolean(svgContent !== undefined || (filePath && isSvgFile(filePath)));
  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (svgContent === undefined) {
      setSvgBlobUrl(null);
      return;
    }
    const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setSvgBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [svgContent]);

  const svgDims = useMemo(() => parseSvgIntrinsicDimensions(svgContent), [svgContent]);
  const activeSrc = svgBlobUrl ?? src;

  const [scaleMode, setScaleMode] = useState<'fit' | 'custom'>('fit');
  const [customScale, setCustomScale] = useState(1);
  const [effectiveScale, setEffectiveScale] = useState(1);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [backdrop, setBackdrop] = useState<BackdropStyle>('checker');
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    setScaleMode('fit');
    setCustomScale(1);
  }, [src]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxOpen]);

  const cycleBackdrop = () => {
    setBackdrop((prev) => (prev === 'checker' ? 'dark' : prev === 'dark' ? 'light' : 'checker'));
  };

  const stepZoom = (factor: number) => {
    const next = clampScale(effectiveScale * factor);
    setCustomScale(next);
    setScaleMode('custom');
  };

  const formattedSize = formatFileBytes(fileSize);

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414]">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0 font-mono text-[11px] text-[#7a7a7a]">
          {dims && (
            <span>
              {dims.w} × {dims.h}
            </span>
          )}
          {formattedSize && <span>{formattedSize}</span>}
          <span className="hidden sm:inline text-[10.5px] text-[#5c5c5c]">
            Wheel to zoom · Drag to pan
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={cycleBackdrop}
            title={`Backdrop: ${backdrop} (click to cycle)`}
            className="h-6 px-1.5 inline-flex items-center gap-1 rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <Grid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => stepZoom(1 / 1.25)}
            title="Zoom out"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-12 text-center font-mono tabular-nums text-[#d4d4d8]">
            {Math.round(effectiveScale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => stepZoom(1.25)}
            title="Zoom in"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setCustomScale(1);
              setScaleMode('custom');
            }}
            title="Actual size (100%)"
            className={`h-6 px-1.5 inline-flex items-center justify-center rounded font-mono text-[10.5px] cursor-pointer ${
              scaleMode === 'custom' && Math.abs(customScale - 1) < 0.01
                ? 'bg-white/[0.12] text-[#f5f5f5]'
                : 'hover:bg-white/[0.08] hover:text-[#f0f0f0]'
            }`}
          >
            1:1
          </button>
          <button
            type="button"
            onClick={() => setScaleMode('fit')}
            title="Fit to viewport"
            className={`h-6 px-1.5 inline-flex items-center gap-1 rounded text-[10.5px] cursor-pointer ${
              scaleMode === 'fit'
                ? 'bg-white/[0.12] text-[#f5f5f5]'
                : 'hover:bg-white/[0.08] hover:text-[#f0f0f0]'
            }`}
          >
            <Minimize2 className="w-3 h-3" />
            <span>Fit</span>
          </button>
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            title="Expand full-window preview"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Pan-Zoom Canvas */}
      <PanZoomViewport
        src={activeSrc}
        alt={filePath}
        isSvg={isSvg}
        svgFallbackDims={svgDims}
        backdrop={backdrop}
        scaleMode={scaleMode}
        customScale={customScale}
        onEffectiveScaleChange={setEffectiveScale}
        onDimensionsLoaded={setDims}
        onUserZoom={(next) => {
          setCustomScale(next);
          setScaleMode('custom');
        }}
      />

      {/* Lightbox Modal */}
      {lightboxOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/90 backdrop-blur-sm">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.08] bg-[#161616] text-xs text-[#d4d4d8]">
            <div className="flex items-center gap-3 font-mono text-[11px]">
              {filePath && <span className="text-[#f0f0f0]">{filePath}</span>}
              {dims && (
                <span className="text-[#8a8a8a]">
                  {dims.w} × {dims.h}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              title="Close (Esc)"
              className="h-7 w-7 inline-flex items-center justify-center rounded-md hover:bg-white/[0.1] text-[#d4d4d8] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <PanZoomViewport
            src={activeSrc}
            alt={filePath}
            isSvg={isSvg}
            svgFallbackDims={svgDims}
            backdrop={backdrop}
            scaleMode={scaleMode}
            customScale={customScale}
            onEffectiveScaleChange={setEffectiveScale}
            onUserZoom={(next) => {
              setCustomScale(next);
              setScaleMode('custom');
            }}
          />
        </div>
      )}
    </div>
  );
};

type ImageDiffMode = '2-up' | 'swipe' | 'onion';

interface DiffImageCardProps {
  src: string;
  label: string;
  backdrop: BackdropStyle;
  scaleMode: 'fit' | 'custom';
  customScale: number;
  onUserZoom: (next: number) => void;
}

const DiffImageCard: React.FC<DiffImageCardProps> = ({
  src,
  label,
  backdrop,
  scaleMode,
  customScale,
  onUserZoom,
}) => {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  return (
    <div className="flex flex-col h-full min-h-[220px] border border-white/[0.08] rounded-md overflow-hidden bg-[#141414]">
      <div className="px-3 py-1.5 text-[11px] font-medium text-[#a3a3a3] bg-[#1c1c1c] border-b border-white/[0.08] flex items-center justify-between shrink-0">
        <span>{label}</span>
        {dims && (
          <span className="font-mono text-[10px] text-[#737373]">
            {dims.w} × {dims.h}
          </span>
        )}
      </div>
      <PanZoomViewport
        src={src}
        alt={label}
        backdrop={backdrop}
        scaleMode={scaleMode}
        customScale={customScale}
        onDimensionsLoaded={setDims}
        onUserZoom={onUserZoom}
      />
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
  const bothPresent = Boolean(originalSrc && modifiedSrc);
  const [mode, setMode] = useState<ImageDiffMode>('2-up');
  const [scaleMode, setScaleMode] = useState<'fit' | 'custom'>('fit');
  const [customScale, setCustomScale] = useState(1);
  const [backdrop, setBackdrop] = useState<BackdropStyle>('checker');
  const [swipePercent, setSwipePercent] = useState(50);
  const [onionOpacity, setOnionOpacity] = useState(0.5);

  const activeMode: ImageDiffMode = bothPresent ? mode : '2-up';

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414]">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3] shrink-0">
        <div className="flex items-center gap-1">
          {bothPresent && (
            <div className="inline-flex items-center rounded-md border border-white/[0.08] bg-[#141414] p-0.5 mr-2">
              {(['2-up', 'swipe', 'onion'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`px-2 py-0.5 text-[10.5px] rounded capitalize cursor-pointer ${
                    activeMode === m ? 'bg-white/[0.12] text-[#f5f5f5]' : 'text-[#8a8a8a] hover:text-[#d4d4d8]'
                  }`}
                >
                  {m === '2-up' ? '2-Up' : m === 'swipe' ? 'Swipe' : 'Onion'}
                </button>
              ))}
            </div>
          )}
          {activeMode === 'onion' && (
            <label className="inline-flex items-center gap-2 text-[10.5px] text-[#a3a3a3]">
              <span>Opacity</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(onionOpacity * 100)}
                onChange={(e) => setOnionOpacity(Number(e.target.value) / 100)}
                className="w-24 accent-sky-400"
              />
            </label>
          )}
          {activeMode === 'swipe' && (
            <label className="inline-flex items-center gap-2 text-[10.5px] text-[#a3a3a3]">
              <span>Split</span>
              <input
                type="range"
                min={0}
                max={100}
                value={swipePercent}
                onChange={(e) => setSwipePercent(Number(e.target.value))}
                className="w-24 accent-sky-400"
              />
            </label>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              setBackdrop((prev) => (prev === 'checker' ? 'dark' : prev === 'dark' ? 'light' : 'checker'))
            }
            title="Cycle backdrop"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <Grid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setCustomScale((z) => clampScale(z / 1.25));
              setScaleMode('custom');
            }}
            title="Zoom out"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-12 text-center font-mono tabular-nums">
            {scaleMode === 'fit' ? 'Fit' : `${Math.round(customScale * 100)}%`}
          </span>
          <button
            type="button"
            onClick={() => {
              setCustomScale((z) => clampScale(z * 1.25));
              setScaleMode('custom');
            }}
            title="Zoom in"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setScaleMode('fit');
              setCustomScale(1);
            }}
            title="Reset to Fit"
            className="h-6 w-6 inline-flex items-center justify-center rounded hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {activeMode === '2-up' && (
        <div
          className={`flex-1 min-h-0 overflow-auto p-4 grid gap-4 ${
            sideBySide ? 'grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {originalSrc ? (
            <DiffImageCard
              src={originalSrc}
              label="Original"
              backdrop={backdrop}
              scaleMode={scaleMode}
              customScale={customScale}
              onUserZoom={(next) => {
                setCustomScale(next);
                setScaleMode('custom');
              }}
            />
          ) : (
            <div className="flex items-center justify-center border border-white/[0.08] rounded-md text-xs text-[#737373] min-h-[160px]">
              Original: (new file)
            </div>
          )}
          {modifiedSrc ? (
            <DiffImageCard
              src={modifiedSrc}
              label="Modified"
              backdrop={backdrop}
              scaleMode={scaleMode}
              customScale={customScale}
              onUserZoom={(next) => {
                setCustomScale(next);
                setScaleMode('custom');
              }}
            />
          ) : (
            <div className="flex items-center justify-center border border-white/[0.08] rounded-md text-xs text-[#737373] min-h-[160px]">
              Modified: (deleted)
            </div>
          )}
        </div>
      )}

      {activeMode === 'onion' && originalSrc && modifiedSrc && (
        <div className="flex-1 min-h-0 p-4 flex items-center justify-center overflow-auto" style={backdropCss(backdrop)}>
          <div className="relative inline-grid place-items-center max-w-full max-h-full">
            <img
              src={originalSrc}
              alt="Original"
              style={scaleMode === 'custom' ? { transform: `scale(${customScale})` } : undefined}
              className="col-start-1 row-start-1 max-w-full max-h-[70vh] object-contain select-none"
            />
            <img
              src={modifiedSrc}
              alt="Modified"
              style={{
                opacity: onionOpacity,
                ...(scaleMode === 'custom' ? { transform: `scale(${customScale})` } : {}),
              }}
              className="col-start-1 row-start-1 max-w-full max-h-[70vh] object-contain select-none"
            />
          </div>
        </div>
      )}

      {activeMode === 'swipe' && originalSrc && modifiedSrc && (
        <div className="flex-1 min-h-0 p-4 flex items-center justify-center overflow-auto" style={backdropCss(backdrop)}>
          <div className="relative inline-grid place-items-center max-w-full max-h-full overflow-hidden rounded border border-white/[0.1]">
            <img
              src={modifiedSrc}
              alt="Modified"
              className="col-start-1 row-start-1 max-w-full max-h-[70vh] object-contain select-none"
            />
            <img
              src={originalSrc}
              alt="Original"
              style={{ clipPath: `inset(0 ${100 - swipePercent}% 0 0)` }}
              className="col-start-1 row-start-1 max-w-full max-h-[70vh] object-contain select-none"
            />
            <div
              style={{ left: `${swipePercent}%` }}
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.8)]"
            />
          </div>
        </div>
      )}
    </div>
  );
};
