import { RetainedOverlay, MenuSurface, PopoverSurface } from './overlays/RadixOverlays';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { markTerminalReady } from '../utils/startup';
import { Terminal, type IMarker } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { attachTerminalImages } from '../utils/terminalImages';
import { attachTerminalInput, encodeTerminalInput } from '../utils/terminalInput';
import { terminalAttachmentPaste } from '../utils/terminalAttachmentPaste';
import { installTerminalLinks, type ResolvedTerminalLink } from '../utils/terminalLinkProvider';
import { TerminalLinkMenu, openTerminalURL, type TerminalFileOpen, type TerminalLinkRequest } from './TerminalLinkMenu';
import { api, CLIENT_ID } from '../api/client';
import { openTakoRealtimeSocket, p2pSession } from '../p2p/p2pSession';
import {
  attachTerminalTouchGestures,
  clampTerminalFontSize,
  computeTerminalDiff,
  createRafWriter,
  createTerminalFrameFreezer,
  type RafWriter,
} from '../utils/terminalGestures';
import { loadSettings, resolveTerminalFontFamily, saveSettings, TakoSettings, usesMobileTerminalFont } from '../utils/settings';
import { MobileDriverOverlay } from './MobileDriverOverlay';
import { MobileTerminalDock } from './MobileTerminalDock';
import {
  type ActiveModifiers,
  encodeKeyCombo,
  type ModifierName,
} from '../utils/mobileTerminalKeys';
import { useTranslation } from '../i18n';
import { ArrowDown, Check, ClipboardPaste, Copy, Eye, Maximize2, RefreshCw, Trash2 } from 'lucide-react';
import { formatShellQuotedPath } from './inspector/sourceControlLogic';

interface TerminalViewProps {
  terminalId: string;
  cwd?: string;
  accountName?: string;
  pid?: number;
  agentCommand?: string;
  agentTitle?: string;
  activityState?: string;
  active: boolean;
  onOpenFile?: TerminalFileOpen;
  onOpenFolder?: (path: string) => void;
  onRename?: () => void;
  onSplit?: (direction: 'vertical' | 'horizontal') => void;
  onStatusChange?: (status: 'running' | 'exited', role: 'controller' | 'viewer') => void;
}

function zoomPreference(terminalId: string, settings: TakoSettings) {
  const mobile = usesMobileTerminalFont();
  const base = mobile ? settings.fontSizeMobile : settings.fontSize;
  const sharedKey = mobile ? 'sharedTerminalZoomMobile' : 'sharedTerminalZoom';
  const localKey = `tako:terminal-zoom:${mobile ? 'mobile' : 'desktop'}:${terminalId}`;
  const local = sessionStorage.getItem(localKey);
  const override = settings.syncTerminalZoomToGlobal ? settings[sharedKey] : local === null ? null : Number(local);
  const size = typeof override === 'number' && Number.isFinite(override) ? override : base;
  return { size: clampTerminalFontSize(size), base, localKey, sharedKey, hasOverride: override != null } as const;
}

function terminalHorizontalInsets(style: CSSStyleDeclaration): number {
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const rail = parseFloat(style.getPropertyValue('--terminal-scrollbar-width')) || 0;
  const gap = parseFloat(style.getPropertyValue('--terminal-scroll-gap')) || 0;
  // Reserve only the rail and text gap on the right of the character grid.
  return padding + rail + gap;
}

/** Fit the grid inside the same content/scrollbar spacing on desktop and mobile. */
function proposeTerminalDims(
  term: Terminal,
  fitAddon: FitAddon,
): { cols: number; rows: number } | undefined {
  const el = term.element;
  const parent = el?.parentElement;
  if (!el || !parent) return undefined;
  const core = (term as unknown as {
    _core?: {
      _renderService?: {
        dimensions?: { css?: { cell?: { width?: number; height?: number } } };
      };
    };
  })._core;
  const cellW = core?._renderService?.dimensions?.css?.cell?.width ?? 0;
  const cellH = core?._renderService?.dimensions?.css?.cell?.height ?? 0;
  if (cellW <= 0 || cellH <= 0) return fitAddon.proposeDimensions();

  const elStyle = window.getComputedStyle(el);
  const padY = (parseFloat(elStyle.paddingTop) || 0) + (parseFloat(elStyle.paddingBottom) || 0);
  const availW = Math.max(0, parent.clientWidth - terminalHorizontalInsets(elStyle));
  const availH = Math.max(0, parent.clientHeight - padY);
  if (availW <= 0 || availH <= 0) return undefined;

  return {
    cols: Math.max(2, Math.floor(availW / cellW + 1e-6)),
    rows: Math.max(1, Math.floor(availH / cellH + 1e-6)),
  };
}

function fitTerminalToContainer(term: Terminal, fitAddon: FitAddon): void {
  const dims = proposeTerminalDims(term, fitAddon);
  if (!dims || isNaN(dims.cols) || isNaN(dims.rows)) return;
  if (term.cols === dims.cols && term.rows === dims.rows) return;
  const core = (term as unknown as {
    _core?: { _renderService?: { clear?: () => void } };
  })._core;
  core?._renderService?.clear?.();
  term.resize(dims.cols, dims.rows);
}

export const TerminalView: React.FC<TerminalViewProps> = React.memo(({
  terminalId,
  agentCommand,
  agentTitle,
  activityState,
  active,
  onOpenFile,
  onOpenFolder,
  onRename,
  onSplit,
  onStatusChange,
}) => {
  const { t } = useTranslation();
  const [linkRequest, setLinkRequestState] = useState<TerminalLinkRequest | null>(null);
  const linkRequestRef = useRef<TerminalLinkRequest | null>(null);
  const setLinkRequest = (request: TerminalLinkRequest | null) => {
    linkRequestRef.current = request;
    setLinkRequestState(request);
  };
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const onOpenFolderRef = useRef(onOpenFolder);
  onOpenFolderRef.current = onOpenFolder;
  const activateLinkRef = useRef<(link: ResolvedTerminalLink, event: MouseEvent) => void>(() => {});
  activateLinkRef.current = (link, event) => {
    const settings = loadSettings();
    const modifier = /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
    const behavior = event.button === 1 ? settings.terminalUrlMiddleClickBehavior : settings.terminalLinkClickBehavior;
    if (!modifier && behavior === 'none') return;
    if (modifier || behavior === 'open') {
      if (link.kind === 'url') openTerminalURL(link.target);
      else if (link.cwd && link.path) {
        if (modifier && event.shiftKey && !p2pSession.isActive() && window.takoDesktop) {
          void api.workspaceDesktopAction(link.cwd, [link.path], 'open').catch(error => showAttachNotice('err', String(error.message || error)));
        } else if (!link.directory) onOpenFileRef.current?.(link.cwd, link.path, {line:link.line,column:link.column,preview:false});
        else if (link.absolutePath && onOpenFolderRef.current) onOpenFolderRef.current(link.absolutePath);
        else setLinkRequest({link,x:event.clientX,y:event.clientY});
      }
      return;
    }
    setLinkRequest({link,x:event.clientX,y:event.clientY});
  };
  useEffect(() => { if (!active) setLinkRequest(null); }, [active]);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef<number>(0);
  const replayingRef = useRef(true);
  const fontSizeRef = useRef<number>(14);
  const renderedFontSizeRef = useRef<number>(fontSizeRef.current);
  const lastSentSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
  const mobileHeightRef = useRef<number>(0);
  const mobileVisibleHeightRef = useRef<number>(0);
  const mobileUserPanPxRef = useRef<number>(0);
  const rafWriterRef = useRef<RafWriter | null>(null);
  const pinchOrigin = useRef<{ x: number; y: number; clientX: number; clientY: number; rowFraction: number } | null>(null);
  const desktopZoomRef = useRef(1);
  const desktopRenderZoomRef = useRef(1);
  const desktopPinchStartRef = useRef(1);
  const [desktopZoom, setDesktopZoom] = useState(1);
  const pendingZoom = useRef(0);
  const zoomRevision = useRef(0);
  const markerRef = useRef<IMarker | undefined>(undefined);
  const scrollLockRef = useRef<{
    until: number;
    toBottom: boolean;
    distanceFromBottom: number;
    anchorText: string;
    rowFraction: number;
    clientY?: number;
  }>({ until: 0, toBottom: true, distanceFromBottom: 0, anchorText: '', rowFraction: 0 });

  const [role, setRole] = useState<'controller' | 'viewer'>('controller');
  const [controllerClientId, setControllerClientId] = useState<string>('');
  const [controllerDevice, setControllerDevice] = useState<'desktop' | 'mobile' | ''>('');
  const [heldAtPhoneFit, setHeldAtPhoneFit] = useState<boolean>(false);
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting' | 'exited'>('connecting');
  const [dims, setDims] = useState<{ cols: number; rows: number }>({ cols: 120, rows: 36 });
  const [flashTakeControl, setFlashTakeControl] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [mobileKbOpen, setMobileKbOpen] = useState(false);
  const [mobileDisplayMode, setMobileDisplayMode] = useState<'phone' | 'desktop'>('phone');
  const mobileDisplayModeRef = useRef<'phone' | 'desktop'>('phone');
  mobileDisplayModeRef.current = mobileDisplayMode;
  const geometryHostRef = useRef(false);
  const adoptGeometry = (mirror: boolean, host?: string) => {
    geometryHostRef.current = mirror && host === CLIENT_ID;
  };
  const requestDisplayMode = (mode: 'phone' | 'desktop') => {
    if (roleRef.current === 'controller' && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: mode === 'desktop' ? 'desktop_view' : 'phone_view' }));
    }
  };
  const [zoomHudSize, setZoomHudSize] = useState<number | null>(null);
  const [zoomHudIsPercent, setZoomHudIsPercent] = useState(false);
  const zoomHudTimerRef = useRef<number | undefined>(undefined);
  const [liveValue, setLiveValue] = useState('');
  const livePrevRef = useRef('');
  const liveInputRef = useRef<HTMLTextAreaElement | null>(null);

  const clientDeviceRef = useRef<'desktop' | 'mobile'>(
    usesMobileTerminalFont() ? 'mobile' : 'desktop',
  );
  const roleRef = useRef(role);
  roleRef.current = role;
  const controllerDeviceRef = useRef(controllerDevice);
  controllerDeviceRef.current = controllerDevice;
  const heldAtPhoneFitRef = useRef(heldAtPhoneFit);
  heldAtPhoneFitRef.current = heldAtPhoneFit;

  const sendPtyResize = (cols: number, rows: number): boolean => {
    if (!geometryHostRef.current && (roleRef.current !== 'controller' || mobileDisplayModeRef.current === 'desktop')) return false;
    if (cols === lastSentSizeRef.current.cols && rows === lastSentSizeRef.current.rows) return false;
    lastSentSizeRef.current = { cols, rows };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'resize', cols, rows }));
      return true;
    }
    return false;
  };

  const syncMobileKeyboardShift = () => {
    const el = containerRef.current;
    const term = termRef.current;
    if (!el) return;
    if (mobileDisplayModeRef.current === 'desktop' && window.innerWidth < 768) {
      el.style.top = '0px';
      return;
    }
    const fullH = mobileHeightRef.current;
    const visH = mobileVisibleHeightRef.current;
    if (window.innerWidth >= 768 || fullH <= 0 || visH <= 0 || fullH - visH <= 4) {
      mobileUserPanPxRef.current = 0;
      if (el.style.top !== '0px') el.style.top = '0px';
      return;
    }

    const maxShift = Math.max(0, fullH - visH);
    if (!term || term.rows <= 0) {
      el.style.top = '0px';
      return;
    }

    const buf = term.buffer.active;
    let activeScreenRow = buf.cursorY;
    // Scan below cursor (up to 12 rows) for the last visibly non-empty line
    // (e.g. CLI bottom status bar or active slash-command menu) when scrolled to bottom.
    if (buf.type === 'normal' && buf.baseY - buf.viewportY <= 1) {
      const maxScanRow = Math.min(term.rows - 1, activeScreenRow + 12);
      for (let r = maxScanRow; r > activeScreenRow; r--) {
        const line = buf.getLine(buf.viewportY + r);
        if (line && line.translateToString(true).replace(/[\u200B-\u200D\uFEFF\u00AD\s]/g, '').length > 0) {
          activeScreenRow = r;
          break;
        }
      }
    }

    const core = (term as unknown as {
      _core?: {
        _renderService?: {
          dimensions?: { css?: { cell?: { height?: number } } };
        };
      };
    })._core;
    const measuredCellH = core?._renderService?.dimensions?.css?.cell?.height;
    const rowHeight =
      measuredCellH && measuredCellH >= 8
        ? measuredCellH
        : Math.max(12, fullH / Math.max(1, term.rows));
    const padBottom = 8;
    const activeBottomPx = Math.min(fullH, (activeScreenRow + 1) * rowHeight + padBottom);
    // Only push the canvas up by the exact amount needed to keep the active line visible above the keyboard!
    // If content only occupies the top half (activeBottomPx <= visH), autoShift is 0 -> top lines NEVER get pushed off-screen!
    const autoShift = Math.max(0, Math.min(maxShift, Math.round(activeBottomPx - visH)));

    const minPan = -autoShift;
    const maxPan = maxShift - autoShift;
    if (mobileUserPanPxRef.current < minPan) mobileUserPanPxRef.current = minPan;
    if (mobileUserPanPxRef.current > maxPan) mobileUserPanPxRef.current = maxPan;

    const totalShift = Math.round(autoShift + mobileUserPanPxRef.current);
    const nextTop = `${-totalShift}px`;
    if (el.style.top !== nextTop) {
      el.style.top = nextTop;
    }
  };

  const layoutFixedGrid = () => {
    const el = containerRef.current;
    const wrapper = wrapperRef.current;
    const term = termRef.current;
    if (!el || !wrapper || !term) return;
    const surface = term.element;
    if (!surface || wrapper.clientWidth < 1) return;
    const viewer = roleRef.current === 'viewer';
    if (window.innerWidth >= 768 && !viewer) return;

    if (viewer || mobileDisplayModeRef.current === 'desktop') {
      const fitDesktop = mobileDisplayModeRef.current === 'desktop' && window.innerWidth < 768;
      const targetCols = term.cols;
      const core = (term as unknown as {
        _core?: {
          _renderService?: {
            dimensions?: { css?: { cell?: { width?: number; height?: number } } };
          };
        };
      })._core;
      const cellW = core?._renderService?.dimensions?.css?.cell?.width || fontSizeRef.current * 0.6;
      const cellH = core?._renderService?.dimensions?.css?.cell?.height || fontSizeRef.current * 1.35;
      const availH = Math.max(100, window.innerWidth < 768 ? mobileHeightRef.current || wrapper.clientHeight : wrapper.clientHeight);
      const surfaceStyle = window.getComputedStyle(surface);
      const horizontalInsets = terminalHorizontalInsets(surfaceStyle);
      const verticalInsets = (parseFloat(surfaceStyle.paddingTop) || 0) + (parseFloat(surfaceStyle.paddingBottom) || 0);
      const neededW = Math.max(wrapper.clientWidth, Math.ceil(targetCols * cellW + horizontalInsets));
      const targetRows = term.rows;
      // Keep the host grid intact. Fit it to the phone at entry, then let explicit font zoom magnify it.
      // Use renderer geometry after resize. CSS zoom changes the character measurement
      // itself in Chromium; a transform on the drawing surface keeps its cells stable.
      const screen = surface.querySelector<HTMLElement>('.xterm-screen');
      const width = Math.ceil((screen?.offsetWidth || targetCols * cellW) + horizontalInsets);
      const height = Math.ceil((screen?.offsetHeight || targetRows * cellH) + verticalInsets);
      const renderZoom = desktopRenderZoomRef.current;
      const scale = fitDesktop
        ? Math.min(1, wrapper.clientWidth / (width / renderZoom)) * desktopZoomRef.current / renderZoom
        : 1;
      wrapper.style.overflowX = 'auto';
      wrapper.style.overflowY = fitDesktop || (viewer && window.innerWidth >= 768) ? 'auto' : 'hidden';
      el.style.right = 'auto';
      el.style.width = `${fitDesktop ? Math.ceil(width * scale) : neededW}px`;
      el.style.height = `${fitDesktop ? Math.ceil(height * scale) : Math.max(availH, height)}px`;
      surface.style.width = fitDesktop ? `${width}px` : '';
      surface.style.height = fitDesktop ? `${height}px` : '';
      surface.style.transformOrigin = fitDesktop ? 'top left' : '';
      surface.style.transform = fitDesktop ? `scale(${scale})` : '';
      el.style.transform = '';
      el.style.transformOrigin = '';

      syncMobileKeyboardShift();
    } else {
      surface.style.width = '';
      surface.style.height = '';
      surface.style.transform = '';
      surface.style.transformOrigin = '';
      wrapper.style.overflowX = 'hidden';
      wrapper.style.overflowY = '';
      wrapper.scrollLeft = 0;
      wrapper.scrollTop = 0;
      el.style.right = '0';
      el.style.width = '';
      el.style.transform = '';
      el.style.transformOrigin = '';
      if (mobileHeightRef.current > 0) {
        el.style.height = `${mobileHeightRef.current}px`;
      }
    }
  };

  const setDesktopScale = (scale: number, clientX?: number, clientY?: number, render = true) => {
    const wrapper = wrapperRef.current;
    const term = termRef.current;
    if (!wrapper || !term?.element) return;
    const next = Math.max(1, Math.min(4, scale));
    const rect = wrapper.getBoundingClientRect();
    const x = (clientX ?? rect.left + rect.width / 2) - rect.left;
    const y = (clientY ?? rect.top + rect.height / 2) - rect.top;
    const previous = term.element.getBoundingClientRect();
    const oldLeft = wrapper.scrollLeft;
    const oldTop = wrapper.scrollTop;
    desktopZoomRef.current = next;
    setDesktopZoom(next);
    if (render && desktopRenderZoomRef.current !== next) {
      desktopRenderZoomRef.current = next;
      term.options.fontSize = fontSizeRef.current * next;
    }
    layoutFixedGrid();
    const current = term.element.getBoundingClientRect();
    wrapper.scrollLeft = (oldLeft + x) * current.width / Math.max(1, previous.width) - x;
    wrapper.scrollTop = (oldTop + y) * current.height / Math.max(1, previous.height) - y;
    if (next === 1) {
      wrapper.scrollLeft = 0;
      wrapper.scrollTop = 0;
    }
  };

  const applyDesktopParkedPhoneFont = (term: Terminal, cols: number, rows: number) => {
    const wrapper = wrapperRef.current;
    if (!wrapper || clientDeviceRef.current !== 'desktop' || cols <= 0 || rows <= 0) return;
    const availW = Math.max(100, wrapper.clientWidth - 24);
    const availH = Math.max(100, wrapper.clientHeight - 12);
    const core = (term as unknown as {
      _core?: {
        _renderService?: {
          dimensions?: { css?: { cell?: { width?: number; height?: number } } };
        };
      };
    })._core;
    const curFont = term.options.fontSize || fontSizeRef.current;
    const cellW = core?._renderService?.dimensions?.css?.cell?.width ?? 0;
    const cellH = core?._renderService?.dimensions?.css?.cell?.height ?? 0;
    const wPerPx = cellW > 0 && curFont > 0 ? cellW / curFont : 0.6;
    const hPerPx = cellH > 0 && curFont > 0 ? cellH / curFont : 1.25;
    const maxByW = availW / (cols * wPerPx);
    const maxByH = availH / (rows * hPerPx);
    const baseFont = fontSizeRef.current;
    const fitted = zoomPreference(terminalId, loadSettings()).hasOverride ? baseFont : Math.max(baseFont, Math.min(22, Math.floor(Math.min(maxByW, maxByH) * 2) / 2));
    if (Number.isFinite(fitted) && Math.abs((term.options.fontSize ?? baseFont) - fitted) >= 0.4) {
      renderedFontSizeRef.current = fitted;
      term.options.fontSize = fitted;
    }
  };

  const syncResizeIfController = () => {
    if (replayingRef.current) return;
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (!fitAddon || !term) return;
    // Never un-park Desktop's xterm grid while a phone is driving or the PTY is held at phone fit.
    const isParkedAtPhoneGrid =
      clientDeviceRef.current === 'desktop' &&
      !geometryHostRef.current && (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current);
    if (roleRef.current === 'viewer' && !geometryHostRef.current) {
      layoutFixedGrid();
      return;
    }
    if ((window.innerWidth >= 768 || mobileDisplayModeRef.current === 'phone') && containerRef.current && wrapperRef.current) {
      if (term.element) {
        term.element.style.top = '';
        term.element.style.width = '';
        term.element.style.height = '';
        term.element.style.transform = '';
        term.element.style.transformOrigin = '';
      }
      containerRef.current.style.width = '';
      containerRef.current.style.right = '0';
      wrapperRef.current.style.overflowX = '';
      wrapperRef.current.style.overflowY = '';
      containerRef.current.style.height = window.innerWidth >= 768 ? '100%' : `${mobileHeightRef.current || wrapperRef.current.clientHeight}px`;
    }
    if (window.innerWidth < 768 && mobileDisplayModeRef.current === 'desktop') {
      layoutFixedGrid();
      return;
    }
    if (window.innerWidth < 768 && mobileHeightRef.current === 0 && wrapperRef.current && containerRef.current) {
      const wh = wrapperRef.current.clientHeight;
      if (wh >= 10) {
        mobileHeightRef.current = Math.round(wh);
        mobileVisibleHeightRef.current = mobileHeightRef.current;
        containerRef.current.style.height = `${mobileHeightRef.current}px`;
      }
    }
    const core = (term as unknown as {
      _core?: {
        _charSizeService?: { measure?: () => void };
        _renderService?: {
          dimensions?: { css?: { cell?: { width?: number; height?: number } } };
          handleCharSizeChanged?: () => void;
        };
        viewport?: { syncScrollArea?: (immediate?: boolean) => void };
      };
    })._core;
    if (!core?._renderService?.dimensions) return;
    try {
      // Only re-measure character cells if they were measured 0x0 while hidden (display: none).
      // Calling handleCharSizeChanged() on normal resizes destroys the WebGL texture atlas and causes stutter.
      const cellW = core._renderService.dimensions.css?.cell?.width ?? 0;
      const cellH = core._renderService.dimensions.css?.cell?.height ?? 0;
      if (cellW <= 0 || cellH <= 0) {
        core._charSizeService?.measure?.();
        core._renderService?.handleCharSizeChanged?.();
      }
      if (isParkedAtPhoneGrid) {
        applyDesktopParkedPhoneFont(term, term.cols, term.rows);
        return;
      }
      // Restore Desktop's configured font size when returning from parked phone-fit mode.
      if (clientDeviceRef.current === 'desktop' && term.options.fontSize !== fontSizeRef.current) {
        renderedFontSizeRef.current = fontSizeRef.current;
        term.options.fontSize = fontSizeRef.current;
      }
      const proposed = proposeTerminalDims(term, fitAddon);
      if (proposed && (proposed.cols !== term.cols || proposed.rows !== term.rows)) {
        fitTerminalToContainer(term, fitAddon);
      }
      if (geometryHostRef.current || roleRef.current === 'controller') {
        sendPtyResize(term.cols, term.rows);
      }
    } catch {
      // Guard against FitAddon reading _renderService.dimensions after teardown
    }
  };

  const flashZoomHud = (size: number) => {
    setZoomHudIsPercent(false);
    if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
    setZoomHudSize(size);
    zoomHudTimerRef.current = window.setTimeout(() => setZoomHudSize(null), 700);
  };

  const findAnchorLine = (term: Terminal, anchorText: string, expectedLine: number): number => {
    if (!anchorText) return -1;
    const buf = term.buffer.active;
    const total = buf.length;
    const center = Math.max(0, Math.min(total - 1, expectedLine));
    for (let delta = 0; delta < total; delta++) {
      const up = center - delta;
      if (up >= 0 && up < total) {
        const line = buf.getLine(up)?.translateToString(true);
        if (line && line.includes(anchorText)) return up;
      }
      if (delta > 0) {
        const down = center + delta;
        if (down >= 0 && down < total) {
          const line = buf.getLine(down)?.translateToString(true);
          if (line && line.includes(anchorText)) return down;
        }
      }
    }
    return -1;
  };

  const captureScroll = (term: Terminal, rowFraction: number, clientY?: number) => {
    const buf = term.buffer.active;
    const isNormal = buf.type === 'normal';
    const wasAtBottom = !isNormal || buf.viewportY === buf.baseY;
    const distanceFromBottom = isNormal ? Math.max(0, buf.baseY - buf.viewportY) : 0;

    let anchorText = '';

    markerRef.current?.dispose();
    markerRef.current = undefined;
    if (!wasAtBottom && isNormal) {
      const anchorOffset = Math.min(term.rows - 1, Math.floor(rowFraction * term.rows));
      const line = buf.viewportY + anchorOffset;
      markerRef.current = term.registerMarker(line - buf.baseY - buf.cursorY);
      anchorText = buf.getLine(line)?.translateToString(true).trim().slice(0, 80) ?? '';
    }
    scrollLockRef.current = {
      until: performance.now() + 2200,
      toBottom: wasAtBottom,
      distanceFromBottom,
      anchorText,
      rowFraction,
      clientY,
    };
  };

  const enforceLockedScroll = (term: Terminal) => {
    const lock = scrollLockRef.current;
    if (performance.now() >= lock.until) return;
    const buf = term.buffer.active;
    const bufSvc = (term as unknown as { _core?: { _bufferService?: { isUserScrolling: boolean } } })._core
      ?._bufferService;
    if (lock.toBottom) {
      if (bufSvc) bufSvc.isUserScrolling = false;
      if (buf.viewportY !== buf.baseY) term.scrollToBottom();
      return;
    }
    if (buf.type !== 'normal') return;
    const fallbackLine = Math.max(0, buf.baseY - lock.distanceFromBottom);
    const marker = markerRef.current;
    const found = marker && !marker.isDisposed ? marker.line : findAnchorLine(term, lock.anchorText, fallbackLine);
    let rowOffset = Math.floor(lock.rowFraction * term.rows);
    if (lock.clientY !== undefined) {
      const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (screen && screen.height > 0) {
        rowOffset = Math.floor((lock.clientY - screen.top) * term.rows / screen.height);
      }
    }
    rowOffset = Math.max(0, Math.min(term.rows - 1, rowOffset));
    const target = Math.max(0, Math.min(buf.baseY, found >= 0 ? found - rowOffset : fallbackLine));
    if (buf.viewportY !== target) {
      term.scrollToLine(target);
    }
    if (buf.baseY - buf.viewportY <= 1 && bufSvc) {
      bufSvc.isUserScrolling = false;
    }
  };

  const clearPreviewTransform = () => {
    const el = containerRef.current;
    if (!el) return;
    el.style.transform = '';
    el.style.transformOrigin = '';
    el.style.willChange = '';
  };

  const setPreviewTransform = (targetFontSize: number) => {
    const el = containerRef.current;
    if (!el) return;
    const baseFont = renderedFontSizeRef.current;
    if (Math.abs(targetFontSize - baseFont) < 0.05) {
      clearPreviewTransform();
      return;
    }
    const scale = targetFontSize / baseFont;
    const origin = pinchOrigin.current;
    el.style.transformOrigin = origin ? `${origin.x}px ${origin.y}px` : '50% 50%';
    el.style.willChange = 'transform';
    el.style.transform = `scale(${scale.toFixed(4)})`;
  };

  // Single-stage zoom commit:
  // 1) Synchronously probe exact proposed {cols, rows} via FitAddon without painting a stretched intermediate frame.
  // 2) Keep the smooth CSS scale preview on screen while ConPTY/Codex streams its ESC[3J repaint into rafWriter's hold buffer.
  // 3) Once the repaint has arrived, swap fontSize + fit() + write(payload) + restore scroll in ONE single render!
  const applyFontSize = (nextSize: number, showHud = true) => {
    const clamped = clampTerminalFontSize(nextSize);
    const previousFont = renderedFontSizeRef.current;
    if (showHud) flashZoomHud(clamped);
    if (clamped === fontSizeRef.current && (roleRef.current !== 'viewer' || renderedFontSizeRef.current === clamped)) {
      setPreviewTransform(clamped);
      return;
    }
    fontSizeRef.current = clamped;
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (!term || !fitAddon) return;

    const revision = ++zoomRevision.current;
    const now = performance.now();
    // Latch scroll state ONLY if not already mid-zoom (prevents rapid 2nd zoom from sampling a half-wiped buffer at line 0!)
    if (!pendingZoom.current || now >= scrollLockRef.current.until) {
      captureScroll(term, pinchOrigin.current?.rowFraction ?? 0.5, pinchOrigin.current?.clientY);
    } else {
      scrollLockRef.current.until = now + 2200;
    }

    pendingZoom.current = 0;

    // If Desktop is parked at phone grid, update fontSize visually without un-parking cols/rows.
    const isParkedAtPhoneGrid =
      clientDeviceRef.current === 'desktop' &&
      !geometryHostRef.current && (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current);
    if (geometryHostRef.current) {
      clearPreviewTransform();
      renderedFontSizeRef.current = clamped;
      term.options.fontSize = clamped;
      syncResizeIfController();
      enforceLockedScroll(term);
      return;
    }
    if (isParkedAtPhoneGrid || roleRef.current === 'viewer') {
      clearPreviewTransform();
      renderedFontSizeRef.current = clamped;
      term.options.fontSize = clamped;
      layoutFixedGrid();
      if (pinchOrigin.current && wrapperRef.current) {
        wrapperRef.current.scrollLeft += pinchOrigin.current.x * (clamped / previousFont - 1);
      }
      enforceLockedScroll(term);
      return;
    }

    // If mobile is in 1:1 Desktop horizontal-pan mode, commit fontSize and recompute desktop canvas directly.
    if (window.innerWidth < 768 && mobileDisplayModeRef.current === 'desktop') {
      renderedFontSizeRef.current = clamped;
      clearPreviewTransform();
      term.options.fontSize = clamped;
      layoutFixedGrid();
      if (pinchOrigin.current && wrapperRef.current) {
        wrapperRef.current.scrollLeft += pinchOrigin.current.x * (clamped / previousFont - 1);
      }
      enforceLockedScroll(term);
      return;
    }

    pendingZoom.current = revision;

    // Probe exact target dimensions synchronously and restore rendered fontSize in the same tick
    // so WebGL never paints an intermediate "stretched" local reflow before PTY repaint arrives.
    const renderedFont = renderedFontSizeRef.current;
    const probeCore = (term as unknown as {
      _core?: {
        _renderService?: {
          _isPaused?: boolean;
          dimensions?: { css?: { cell?: { width?: number; height?: number } } };
        };
      };
    })._core;
    const prevCellW = probeCore?._renderService?.dimensions?.css?.cell?.width ?? 0;
    const prevCellH = probeCore?._renderService?.dimensions?.css?.cell?.height ?? 0;
    let proposed: { cols: number; rows: number } | undefined;
    if (probeCore?._renderService?._isPaused && prevCellW > 0 && prevCellH > 0 && renderedFont > 0) {
      // While RenderService is paused (e.g. rapid back-to-back pinch zooms), setting options.fontSize
      // defers char-size measurement; estimate directly from the proportional ratio to avoid stale cols.
      const curDims = proposeTerminalDims(term, fitAddon);
      if (curDims) {
        const ratio = renderedFont / clamped;
        proposed = {
          cols: Math.max(2, Math.floor(curDims.cols * ratio)),
          rows: Math.max(1, Math.floor(curDims.rows * ratio)),
        };
      }
    } else {
      term.options.fontSize = clamped;
      proposed = proposeTerminalDims(term, fitAddon);
      term.options.fontSize = renderedFont;
    }

    setPreviewTransform(clamped);

    const targetCols = proposed?.cols ?? term.cols;
    const targetRows = proposed?.rows ?? term.rows;
    const willResizePty = sendPtyResize(targetCols, targetRows);

    // Phase 1 (before parsing buffered payload, while RenderService & Viewport are frozen):
    // resize the internal buffer grid to (targetCols, targetRows) so incoming cursor positions
    // and line wraps in payload match the new dimensions without clearing the WebGL canvas yet.
    const prepareBufferForParse = () => {
      if (revision !== zoomRevision.current || !termRef.current || roleRef.current !== 'controller') return;
      if (termRef.current.cols !== targetCols || termRef.current.rows !== targetRows) {
        termRef.current.resize(targetCols, targetRows);
      }
    };

    // Phase 2 (after 100% of payload is parsed, right before RenderService & Viewport unfreeze):
    // remove CSS scale preview, apply the new fontSize + fresh cell measurement + fit, and sync PTY
    // if true measured dimensions differ from the pre-probe estimate (prevents stale narrow cols).
    const commitFontAndScrollAfterParse = () => {
      if (revision !== zoomRevision.current || !termRef.current || !fitRef.current) return;
      pendingZoom.current = 0;
      const targetFont = fontSizeRef.current;
      renderedFontSizeRef.current = targetFont;
      clearPreviewTransform();
      termRef.current.options.fontSize = targetFont;
      const commitCore = (termRef.current as unknown as {
        _core?: {
          _charSizeService?: { measure?: () => void };
          _renderService?: { handleCharSizeChanged?: () => void };
        };
      })._core;
      commitCore?._charSizeService?.measure?.();
      commitCore?._renderService?.handleCharSizeChanged?.();
      if (roleRef.current === 'controller') {
        fitTerminalToContainer(termRef.current, fitRef.current);
        sendPtyResize(termRef.current.cols, termRef.current.rows);
      }
      enforceLockedScroll(termRef.current);
    };

    if (rafWriterRef.current) {
      rafWriterRef.current.beginResizeHold(willResizePty, prepareBufferForParse, commitFontAndScrollAfterParse);
    } else {
      prepareBufferForParse();
      commitFontAndScrollAfterParse();
    }
  };

  const changeZoom = (size: number | null) => {
    const settings = loadSettings();
    const pref = zoomPreference(terminalId, settings);
    const override = size === null ? null : clampTerminalFontSize(size);
    if (settings.syncTerminalZoomToGlobal) {
      applyFontSize(override ?? pref.base);
      if (settings[pref.sharedKey] !== override) saveSettings({ [pref.sharedKey]: override });
    } else {
      if (override === null) sessionStorage.removeItem(pref.localKey);
      else sessionStorage.setItem(pref.localKey, String(override));
      applyFontSize(override ?? pref.base);
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // This effect owns a fresh xterm buffer. A previous renderer's byte offset
    // cannot resume that empty buffer, even when the React refs survive a
    // terminal change, effect replay, or development refresh. Reconnects below
    // keep their offset because they reuse this renderer instead.
    seqRef.current = 0;
    replayingRef.current = true;
    lastSentSizeRef.current = { cols: 0, rows: 0 };

    const isMobile = window.innerWidth < 768;
    const initSettings = loadSettings();
    fontSizeRef.current = zoomPreference(terminalId, initSettings).size;
    renderedFontSizeRef.current = fontSizeRef.current;
    const term = new Terminal({
      allowProposedApi: true, // ImageAddon uses the parser and buffer APIs.
      cursorBlink: initSettings.cursorBlink,
      cursorStyle: initSettings.cursorStyle,
      cursorInactiveStyle: initSettings.cursorStyle === 'block' ? 'outline' : initSettings.cursorStyle,
      fontSize: fontSizeRef.current,
      fontFamily: resolveTerminalFontFamily(initSettings.fontFamily, isMobile),
      fontWeight: '400',
      fontWeightBold: '700',
      drawBoldTextInBrightColors: true,
      scrollSensitivity: 1.15,
      scrollbar: { width: isMobile ? 3 : 7 },
      fastScrollSensitivity: 5,
      scrollOnUserInput: true,
      allowTransparency: false,
      minimumContrastRatio: 3,
      theme: {
        background: '#282c34',
        // Setting scrollbar.width also enables xterm's overview ruler border.
        overviewRulerBorder: 'transparent',
        foreground: '#ffffff',
        cursor: '#ffffff',
        cursorAccent: '#282c34',
        selectionBackground: '#5a7898',
        selectionForeground: '#ffffff',
        black: '#1d1f21',
        red: '#cc6666',
        green: '#b5bd68',
        yellow: '#f0c674',
        blue: '#81a2be',
        magenta: '#b294bb',
        cyan: '#8abeb7',
        white: '#c5c8c6',
        brightBlack: '#666666',
        brightRed: '#d54e53',
        brightGreen: '#b9ca4a',
        brightYellow: '#e7c547',
        brightBlue: '#7aa6da',
        brightMagenta: '#c397d8',
        brightCyan: '#70c0b1',
        brightWhite: '#eaeaea',
      },
      scrollback: isMobile ? initSettings.scrollbackMobile : initSettings.scrollbackDesktop,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    term.element?.style.setProperty('--terminal-scrollbar-width', `${term.options.scrollbar?.width ?? 7}px`);

    let webglAddon: WebglAddon | null = null;
    // Remote browsers use DOM rows, which only cover the visible grid and avoid
    // a dedicated WebGL canvas/texture atlas per terminal on phones and laptops.
    // The native app keeps its existing accelerated renderer.
    if (window.takoDesktop) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          try {
            webgl.dispose();
          } catch {
            // ignore webgl dispose error
          }
        });
        term.loadAddon(webgl);
        webglAddon = webgl;
      } catch {
        // Graceful fallback to default DOM renderer
      }
    }
    // Load after the renderer so image tiles follow the active canvas, including
    // alternate-screen changes, scrolling, and terminal resizes. Terminal.dispose
    // owns the addon's parser handlers and image storage.
    const { dispose: disposeImages, ready: imagesReady } = attachTerminalImages(term, isMobile);
    fitTerminalToContainer(term, fitAddon);

    termRef.current = term;
    fitRef.current = fitAddon;

    const cancelScrollLock = () => {
      scrollLockRef.current.until = 0;
    };
    let wheelDelta = 0;
    let wheelSteps = 0;
    let lastWheelTime = 0;
    let wheelFrame = 0;
    const onTrustedWheel = (ev: WheelEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.deltaY !== 0) {
        ev.preventDefault();
        ev.stopPropagation();
        const now = performance.now();
        if (now - lastWheelTime > 200 || Math.sign(wheelDelta) !== Math.sign(ev.deltaY)) wheelDelta = 0;
        lastWheelTime = now;
        const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? el.clientHeight : 1;
        wheelDelta += ev.deltaY * unit;
        const steps = Math.trunc(wheelDelta / 40);
        wheelDelta -= steps * 40;
        wheelSteps -= Math.sign(steps);
        if (steps && !wheelFrame) {
          wheelFrame = requestAnimationFrame(() => {
            wheelFrame = 0;
            changeZoom(fontSizeRef.current + wheelSteps);
            wheelSteps = 0;
          });
        }
        return;
      }
      if (ev.isTrusted) cancelScrollLock();
    };
    el.addEventListener('wheel', onTrustedWheel, { capture: true, passive: false });
    const frameFreezer = createTerminalFrameFreezer(term, () => {
      enforceLockedScroll(term);
      syncMobileKeyboardShift();
    });
    const syncScrollBadge = () => {
      // Never fight xterm during a frozen multi-line parse (term.onScroll fires on every \n!)
      if (frameFreezer.isFrozen()) return;
      const buf = term.buffer.active;
      if (buf.type !== 'normal') {
        setShowScrollBottom((prev) => (prev ? false : prev));
        return;
      }
      // xterm's scrollback lives in its buffer/custom scrollbar. The legacy
      // .xterm-viewport element no longer exposes the actual scroll position.
      const away = buf.baseY - buf.viewportY > 2;
      setShowScrollBottom((prev) => (prev === away ? prev : away));
    };
    const scrollDisp = term.onScroll(() => { syncScrollBadge(); setLinkRequest(null); });
    const bufferDisp = term.buffer.onBufferChange(syncScrollBadge);
    const rafWriter = createRafWriter(
      term,
      () => {
        enforceLockedScroll(term);
        syncScrollBadge();
        syncMobileKeyboardShift();
      },
      (frozen, onUnfreeze) => frameFreezer.setHoldFreeze(frozen, onUnfreeze),
    );
    rafWriterRef.current = rafWriter;

    const cursorDisp = term.onCursorMove(() => {
      if (!frameFreezer.isFrozen()) {
        syncMobileKeyboardShift();
      }
    });

    const links = installTerminalLinks(term, {
      canActivate: event => {
        const settings = loadSettings();
        return (/Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey) ||
          (event.button === 1 ? settings.terminalUrlMiddleClickBehavior : settings.terminalLinkClickBehavior) !== 'none';
      },
      resolve: (paths, cwd) => paths.length ? api.terminalLinkTargets(terminalId, paths, cwd).then(result => result.items) : Promise.resolve([]),
      activate: (link, event) => activateLinkRef.current(link, event),
      hint: () => `${/Mac/.test(navigator.platform) ? 'Cmd' : 'Ctrl'}+click to open; click for actions`,
    });
    const dataDisp = attachTerminalInput(term, (data, userInput, binary) => links.handleInput(data, () => sendRawSequence(data, userInput, binary)));

    // Smart copy/paste keybindings (Windows/Linux/macOS):
    // - Ctrl+C / Cmd+C: copies when text is selected, otherwise sends normal SIGINT (^C)
    // - Ctrl+Shift+C / Ctrl+Insert: always copies selection (never sends ^C)
    // - Ctrl+V / Cmd+V: lets browser fire native `paste` event (intercepted below for text + images)
    // - Ctrl+Shift+V / Shift+Insert: triggers clipboard paste directly (text + images)
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown') return true;
      const key = ev.key.toLowerCase();
      const ctrlOrMeta = (ev.ctrlKey || ev.metaKey) && !ev.altKey;

      // Copy: Ctrl+Shift+C or Ctrl+Insert
      if ((ctrlOrMeta && ev.shiftKey && key === 'c') || (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key === 'Insert')) {
        if (term.hasSelection()) {
          ev.preventDefault();
          void clipboardActionsRef.current.copySelection();
        }
        return false;
      }

      // Smart Ctrl+C / Cmd+C: copy if selection exists, else pass ^C through to PTY
      if (ctrlOrMeta && !ev.shiftKey && key === 'c') {
        if (term.hasSelection()) {
          ev.preventDefault();
          void clipboardActionsRef.current.copySelection();
          return false;
        }
        return true;
      }

      // Paste: Ctrl+V / Cmd+V â€” return false so xterm doesn't emit raw ^V;
      // do NOT preventDefault so browser fires native `paste` event handled below (supports both text & images).
      if (ctrlOrMeta && !ev.shiftKey && key === 'v') {
        return false;
      }

      // Paste: Ctrl+Shift+V or Shift+Insert â€” trigger async clipboard read directly
      if ((ctrlOrMeta && ev.shiftKey && key === 'v') || (!ev.ctrlKey && !ev.metaKey && ev.shiftKey && !ev.altKey && ev.key === 'Insert')) {
        ev.preventDefault();
        void clipboardActionsRef.current.pasteFromClipboard();
        return false;
      }

      // Let global Ctrl+Shift+F (Explorer Contents search) bubble to window without sending ^F to PTY
      if (ctrlOrMeta && ev.shiftKey && key === 'f') {
        return false;
      }

      // Font size zoom: Ctrl/Cmd + (+/=), (-), (0 to reset to global setting or 14px)
      if (ctrlOrMeta && !ev.altKey && (key === '+' || key === '=' || key === '-' || key === '_' || key === '0')) {
        ev.preventDefault();
        changeZoom(key === '0' ? null : fontSizeRef.current + (key === '-' || key === '_' ? -1 : 1));
        return false;
      }

      return true;
    });

    // Capture-phase native `paste` handler on terminal container:
    // - Local desktop + clipboard image: forward Ctrl+V (\x16) to PTY so native TUI agents
    //   (agy, codex, etc.) read the Windows clipboard directly and attach [Image #1].
    // - Remote/LAN or non-image files: upload to host temp dir and inject via bracketed paste.
    // - Text: forward via term.paste for bracketed paste.
    const isLocalClient = (() => {
      const h = window.location.hostname;
      return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === 'wails.localhost' || h === '';
    })();

    const onNativePaste = (ev: ClipboardEvent) => {
      const cd = ev.clipboardData;
      if (!cd) return;
      const files: File[] = [];
      if (cd.items) {
        for (let i = 0; i < cd.items.length; i++) {
          const item = cd.items[i];
          if (item.kind === 'file') {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
      if (files.length > 0) {
        ev.preventDefault();
        ev.stopPropagation();
        const allImages = files.every((f) => f.type.startsWith('image/'));
        if (isLocalClient && allImages) {
          clipboardActionsRef.current.sendCtrlV();
        } else {
          void clipboardActionsRef.current.uploadFiles(files);
        }
        return;
      }
      const text = cd.getData('text/plain');
      if (text) {
        ev.preventDefault();
        ev.stopPropagation();
        term.paste(text);
      }
    };
    el.addEventListener('paste', onNativePaste, true);

    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
      if (ev.shiftKey || ev.ctrlKey) {
        setTermContextMenu({
          x: Math.min(ev.clientX, window.innerWidth - 188),
          y: Math.min(ev.clientY, window.innerHeight - 168),
          hasSelection: term.hasSelection(),
        });
        return;
      }
      if (term.hasSelection()) {
        void clipboardActionsRef.current.copySelection();
      } else {
        void clipboardActionsRef.current.pasteFromClipboard();
      }
    };
    el.addEventListener('contextmenu', onContextMenu);

    let cancelled = false;
    let exited = false;
    let reconnectTimer: number | undefined;
    let connectTimer: number | undefined;
    let resumeProbeTimer: number | undefined;
    let resumeProbeSocket: WebSocket | null = null;
    let resumeProbeID = 0;
    let connectAttempt = 0;
    let redrawOnNextReconnect = false;

    const clearResumeProbe = () => {
      window.clearTimeout(resumeProbeTimer);
      resumeProbeTimer = undefined;
      resumeProbeSocket = null;
    };

    const retireSocket = () => {
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        ws.close();
      }
    };

    const retryConnection = (delay: number) => {
      if (cancelled || exited) return;
      connectAttempt++;
      window.clearTimeout(connectTimer);
      window.clearTimeout(reconnectTimer);
      clearResumeProbe();
      retireSocket();
      setConnState('reconnecting');
      reconnectTimer = window.setTimeout(() => { void connect(true); }, delay);
    };

    const connect = async (isReconnect: boolean) => {
      if (cancelled || exited) return;
      const attempt = ++connectAttempt;
      replayingRef.current = true;
      window.clearTimeout(connectTimer);
      // Require the server's hello, not just an open RTCDataChannel.
      connectTimer = window.setTimeout(() => retryConnection(1500), 12_000);
      setConnState(isReconnect ? 'reconnecting' : 'connecting');
      try {
        await imagesReady;
        if (cancelled || attempt !== connectAttempt) return;
        const dev = clientDeviceRef.current;
        // Redraw once after losing a working stream. Failed handshakes must not
        // repeatedly resize Codex on the PC on every retry.
        const redraw = isReconnect && redrawOnNextReconnect;
        redrawOnNextReconnect = false;
        let ws: WebSocket;
        if (p2pSession.isActive()) {
          ws = openTakoRealtimeSocket(
            `/api/v1/terminals/${terminalId}/stream?client_id=${encodeURIComponent(CLIENT_ID)}&device=${dev}&after_seq=${seqRef.current}&redraw=${redraw ? 'true' : 'false'}`,
          );
        } else {
          const { ticket } = await api.wsTicket();
          if (cancelled || attempt !== connectAttempt) return;
          const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
          const url = `${proto}//${location.host}/api/v1/terminals/${terminalId}/stream?client_id=${encodeURIComponent(CLIENT_ID)}&device=${dev}&after_seq=${seqRef.current}&redraw=${redraw ? 'true' : 'false'}&ticket=${encodeURIComponent(ticket)}`;
          ws = openTakoRealtimeSocket(url);
        }
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;
        let receivingReplay = true;
        let replayHasStartSequence = false;

        const applyViewerGrid = (cols?: number, rows?: number) => {
          if (cols && rows && cols > 0 && rows > 0) {
            try {
              if (term.cols !== cols || term.rows !== rows) {
                term.resize(cols, rows);
              }
              layoutFixedGrid();
            } catch {
              // ignore resize on disposed terminal
            }
          }
        };

        ws.onmessage = (ev) => {
          if (cancelled || attempt !== connectAttempt || wsRef.current !== ws) return;
          if (ev.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(ev.data);
            if (receivingReplay) {
              window.clearTimeout(connectTimer);
              connectTimer = window.setTimeout(() => retryConnection(1500), 12_000);
            }
            if (!receivingReplay || replayHasStartSequence) seqRef.current += bytes.byteLength;
            rafWriter.write(bytes);
            return;
          }
          if (typeof ev.data !== 'string') return;
          try {
            const msg = JSON.parse(ev.data);
            switch (msg.type) {
              case 'pong':
                if (resumeProbeSocket === ws && msg.probe === String(resumeProbeID)) clearResumeProbe();
                if (msg.needs_replay) retryConnection(0);
                break;
              case 'output_gap':
                retryConnection(0);
                break;
              case 'hello':
                window.clearTimeout(connectTimer);
                connectTimer = window.setTimeout(() => retryConnection(1500), 12_000);
                adoptGeometry(Boolean(msg.desktop_mirror), msg.geometry_host);
                roleRef.current = msg.role;
                controllerDeviceRef.current = msg.controller_device || '';
                heldAtPhoneFitRef.current = Boolean(msg.held_at_phone_fit);
                setRole(msg.role);
                setControllerClientId(msg.controller_client_id || '');
                setControllerDevice(msg.controller_device || '');
                setHeldAtPhoneFit(Boolean(msg.held_at_phone_fit));
                setDims({ cols: msg.cols, rows: msg.rows });
                // Replay contains cursor-addressed output produced on the host's
                // grid. Parse it at that size before requesting the phone grid.
                applyViewerGrid(msg.cols, msg.rows);
                replayHasStartSequence = typeof msg.replay_start_seq === 'number';
                if (replayHasStartSequence) seqRef.current = msg.replay_start_seq;
                // This restores modes evicted from the bounded host replay.
                // It is emulator state, not new PTY output: do not advance seq.
                if (typeof msg.replay_prefix === 'string' && msg.replay_prefix) {
                  rafWriter.write(encodeTerminalInput(msg.replay_prefix));
                }
                if (msg.status === 'exited') {
                  window.clearTimeout(connectTimer);
                  exited = true;
                  setConnState('exited');
                }
                onStatusChangeRef.current?.(msg.status, msg.role);
                break;
              case 'control_changed': {
                adoptGeometry(Boolean(msg.desktop_mirror), msg.geometry_host);
                const desktopReclaimed = roleRef.current === 'viewer' && msg.role === 'controller' &&
                  clientDeviceRef.current === 'desktop';
                roleRef.current = msg.role;
                controllerDeviceRef.current = msg.controller_device || '';
                heldAtPhoneFitRef.current = Boolean(msg.held_at_phone_fit);
                setRole(msg.role);
                setControllerClientId(msg.controller_client_id || '');
                setControllerDevice(msg.controller_device || '');
                setHeldAtPhoneFit(Boolean(msg.held_at_phone_fit));
                if (msg.cols && msg.rows) setDims({ cols: msg.cols, rows: msg.rows });
                onStatusChangeRef.current?.('running', msg.role);
                if (msg.role === 'controller' || geometryHostRef.current) {
                  if (mobileDisplayModeRef.current === 'desktop') {
                    applyViewerGrid(msg.cols, msg.rows);
                    requestDisplayMode('desktop');
                  }
                  lastSentSizeRef.current = { cols: msg.cols ?? 0, rows: msg.rows ?? 0 };
                  if (desktopReclaimed) {
                    // A reclaim resumes input at the live prompt, including after a delayed PTY redraw.
                    scrollLockRef.current = {
                      until: performance.now() + 2200,
                      toBottom: true, distanceFromBottom: 0, anchorText: '', rowFraction: 0,
                    };
                  }
                  requestAnimationFrame(() => {
                    if (cancelled || roleRef.current !== 'controller') return;
                    if (!el.clientWidth || !el.clientHeight) return;
                    syncResizeIfController();
                    if (desktopReclaimed) enforceLockedScroll(term);
                  });
                } else {
                  applyViewerGrid(msg.cols, msg.rows);
                }
                break;
              }
              case 'replay_end':
                window.clearTimeout(connectTimer);
                receivingReplay = false;
                redrawOnNextReconnect = true;
                if (typeof msg.seq === 'number') seqRef.current = msg.seq;
                rafWriter.afterPendingWrites(() => {
                  if (cancelled || attempt !== connectAttempt) return;
                  if (!exited) setConnState('connected');
                  markTerminalReady();
                  replayingRef.current = false;
                  if (roleRef.current === 'controller' || geometryHostRef.current) {
                    if (mobileDisplayModeRef.current === 'desktop') requestDisplayMode('desktop');
                    lastSentSizeRef.current = { cols: 0, rows: 0 };
                    syncResizeIfController();
                  } else {
                    layoutFixedGrid();
                  }
                  try {
                    term.scrollToBottom();
                    syncScrollBadge();
                    syncMobileKeyboardShift();
                  } catch {
                    // ignore if terminal already disposed
                  }
                });
                break;
              case 'resized':
                setDims({ cols: msg.cols, rows: msg.rows });
                adoptGeometry(Boolean(msg.desktop_mirror), msg.geometry_host);
                if (geometryHostRef.current) {
                  lastSentSizeRef.current = { cols: msg.cols, rows: msg.rows };
                  if (el.clientWidth && el.clientHeight) syncResizeIfController();
                  break;
                }
                if (msg.desktop_mirror && mobileDisplayModeRef.current === 'desktop') {
                  applyViewerGrid(msg.cols, msg.rows);
                  break;
                }
                if (roleRef.current !== 'controller') {
                  const cols = msg.cols;
                  const rows = msg.rows;
                  rafWriter.beginResizeHold(true, () => {
                    if (!cancelled && !geometryHostRef.current && roleRef.current !== 'controller') {
                      applyViewerGrid(cols, rows);
                    }
                  }, () => {});
                }
                break;
              case 'attachment_paste_error':
                showAttachNotice('err', msg.message || 'Could not attach files.');
                break;
              case 'exited':
                window.clearTimeout(connectTimer);
                exited = true;
                setConnState('exited');
                term.writeln(`\r\n\x1b[90m[Process exited with code ${msg.exit_code ?? 0}]\x1b[0m`);
                onStatusChangeRef.current?.('exited', roleRef.current);
                break;
            }
          } catch {
            // ignore malformed control frame
          }
        };
        ws.onclose = () => {
          if (attempt === connectAttempt) retryConnection(1500);
        };
        ws.onerror = () => { if (attempt === connectAttempt) retryConnection(1500); };
      } catch {
        if (attempt === connectAttempt) retryConnection(2000);
      }
    };

    connect(false);
    const checkResumedStream = () => {
      if (cancelled || exited || document.visibilityState === 'hidden') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        retryConnection(0);
        return;
      }
      // Keep receiving/rendering output while checking liveness. Visibility is
      // not a disconnect: closing a healthy stream here forced a replay and a
      // PTY redraw on every app switch, making live answers appear to stop.
      if (replayingRef.current || resumeProbeSocket === ws) return;
      resumeProbeSocket = ws;
      const probe = String(++resumeProbeID);
      resumeProbeTimer = window.setTimeout(() => {
        if (wsRef.current === ws) retryConnection(0);
      }, 2500);
      try {
        ws.send(JSON.stringify({ type: 'ping', probe }));
      } catch {
        retryConnection(0);
      }
    };
    let wasHidden = document.visibilityState === 'hidden';
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        clearResumeProbe();
      } else if (wasHidden) {
        wasHidden = false;
        checkResumedStream();
      }
    };
    const onOnline = () => checkResumedStream();
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) checkResumedStream(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('pageshow', onPageShow);

    let lastW = 0;
    let lastH = 0;
    let resizeTimer: number | undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 10 || rect.height < 10) return;
      const widthChanged = Math.abs(rect.width - lastW) >= 2;
      const heightChanged = Math.abs(rect.height - lastH) >= 2;
      if (!widthChanged && !heightChanged) return;

      const isMobileViewport = window.innerWidth < 768;
      if (isMobileViewport) {
        // Lock terminal height once per viewport width (only reset on initial mount or orientation change).
        // Because containerRef is anchored to top:0 and shifted only by the exact active content height
        // inside overflow-hidden wrapperRef, keyboard open/close NEVER resizes WebGL or ConPTY -> 0% flicker,
        // and sparse content at the top is NEVER pushed off-screen by empty bottom rows!
        const needsInit = mobileHeightRef.current === 0 || widthChanged;
        if (needsInit) {
          mobileHeightRef.current = Math.round(rect.height);
          if (mobileDisplayModeRef.current !== 'desktop') {
            el.style.height = `${mobileHeightRef.current}px`;
          }
        } else if (rect.height > mobileHeightRef.current) {
          mobileHeightRef.current = Math.round(rect.height);
          if (mobileDisplayModeRef.current !== 'desktop') {
            el.style.height = `${mobileHeightRef.current}px`;
          }
        }
        mobileVisibleHeightRef.current = Math.round(rect.height);
        const kbOpen = mobileHeightRef.current - rect.height > 120;
        if (!kbOpen) {
          mobileUserPanPxRef.current = 0;
        }
        setMobileKbOpen((prev) => (prev === kbOpen ? prev : kbOpen));
        if (mobileDisplayModeRef.current === 'desktop' || roleRef.current === 'viewer') {
          if (widthChanged || heightChanged) layoutFixedGrid();
        } else {
          syncMobileKeyboardShift();
        }
        if (!needsInit) {
          lastH = rect.height;
          return;
        }
      } else {
        el.style.height = '100%';
        el.style.top = '0px';
        mobileUserPanPxRef.current = 0;
        setMobileKbOpen(false);
      }

      lastW = rect.width;
      lastH = rect.height;
      const isParkedDesktop =
        clientDeviceRef.current === 'desktop' &&
        !geometryHostRef.current && (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current);
      if (isParkedDesktop && termRef.current) {
        layoutFixedGrid();
        return;
      }
      if (roleRef.current !== 'controller' && !geometryHostRef.current) {
        layoutFixedGrid();
        return;
      }

      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (cancelled || !termRef.current) return;
        const buf = termRef.current.buffer.active;
        const wasAtBottom = buf.viewportY >= buf.baseY - 2;
        const distanceFromBottom = buf.type === 'normal' ? buf.baseY - buf.viewportY : 0;
        syncResizeIfController();
        if (wasAtBottom) {
          termRef.current.scrollToBottom();
          requestAnimationFrame(() => termRef.current?.scrollToBottom());
        } else if (termRef.current.buffer.active.type === 'normal') {
          const next = termRef.current.buffer.active;
          termRef.current.scrollLines(next.baseY - distanceFromBottom - next.viewportY);
        }
      }, 100);
    });
    if (wrapperRef.current) ro.observe(wrapperRef.current);

    const detachTouch = attachTerminalTouchGestures(el, {
      getTerminal: () => termRef.current,
      getFontSize: () => mobileDisplayModeRef.current === 'desktop' ? desktopZoomRef.current * 100 : fontSizeRef.current,
      clampPinchSize: (size) => mobileDisplayModeRef.current === 'desktop'
        ? Math.max(100, Math.min(400, size))
        : null,
      onPinchStart: (x, y) => {
        desktopPinchStartRef.current = desktopZoomRef.current;
        const rect = el.getBoundingClientRect();
        const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect() ?? rect;
        pinchOrigin.current = {
          x: (x - rect.left) * el.offsetWidth / Math.max(1, rect.width),
          y: (y - rect.top) * el.offsetHeight / Math.max(1, rect.height),
          clientX: x,
          clientY: y,
          rowFraction: Math.max(0, Math.min(1, (y - screen.top) / Math.max(1, screen.height))),
        };
      },
      onPinchPreview: (previewSize) => {
        if (mobileDisplayModeRef.current === 'desktop') {
          const origin = pinchOrigin.current;
          setDesktopScale(previewSize / 100, origin?.clientX, origin?.clientY, false);
          if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
          setZoomHudIsPercent(true);
          setZoomHudSize(Math.round(previewSize));
          return;
        }
        setPreviewTransform(previewSize);
        setZoomHudIsPercent(false);
        if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
        setZoomHudSize(clampTerminalFontSize(previewSize));
      },
      onPinchEnd: (committedSize) => {
        if (mobileDisplayModeRef.current === 'desktop') {
          if (committedSize === null) {
            setDesktopScale(desktopPinchStartRef.current, pinchOrigin.current?.clientX, pinchOrigin.current?.clientY);
          } else {
            setDesktopScale(committedSize / 100, pinchOrigin.current?.clientX, pinchOrigin.current?.clientY);
          }
          if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
          zoomHudTimerRef.current = window.setTimeout(() => setZoomHudSize(null), 700);
          pinchOrigin.current = null;
          return;
        }
        if (committedSize !== null) {
          changeZoom(committedSize);
        } else {
          setPreviewTransform(fontSizeRef.current);
          if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
          zoomHudTimerRef.current = window.setTimeout(() => setZoomHudSize(null), 500);
        }
        pinchOrigin.current = null;
      },
      onUserScroll: cancelScrollLock,
      onHorizontalPan: (dx) => {
        const wrapper = wrapperRef.current;
        if (wrapper && wrapper.scrollWidth > wrapper.clientWidth) wrapper.scrollLeft -= dx;
      },
      onVerticalPan: (dy: number) => {
        const wrapper = wrapperRef.current;
        if ((roleRef.current === 'viewer' || mobileDisplayModeRef.current === 'desktop') && wrapper && wrapper.scrollHeight > wrapper.clientHeight) {
          const before = wrapper.scrollTop;
          wrapper.scrollTop -= dy;
          return before - wrapper.scrollTop;
        }
        // When mobile keyboard is open and the fixed-height canvas is taller than the visible window,
        // let 1-finger vertical drag pan the visible window over the canvas before scrolling xterm buffer!
        const fullH = mobileHeightRef.current;
        const visH = mobileVisibleHeightRef.current;
        if (mobileDisplayModeRef.current === 'desktop' || window.innerWidth >= 768 || fullH - visH <= 4) return 0;
        const elNow = containerRef.current;
        const currentShift = elNow ? -parseFloat(elNow.style.top || '0') || 0 : 0;
        const maxShift = Math.max(0, fullH - visH);
        // dy > 0 means finger moves down -> reveal upper part of canvas (reduce shift)
        // dy < 0 means finger moves up -> reveal lower part of canvas (increase shift)
        const targetShift = Math.max(0, Math.min(maxShift, currentShift - dy));
        const consumedShift = currentShift - targetShift;
        if (Math.abs(consumedShift) > 0.1) {
          mobileUserPanPxRef.current -= consumedShift;
          syncMobileKeyboardShift();
          return consumedShift;
        }
        return 0;
      },
      onTap: () => {
        // Link activation starts on mouseup; its synthetic click must not
        // focus the mobile input and dismiss the menu opened by that same tap.
        if (linkRequestRef.current) return;
        if (window.innerWidth < 768 && liveInputRef.current) {
          liveInputRef.current.focus();
        } else {
          termRef.current?.focus();
        }
      },
    });

    return () => {
      cancelled = true;
      connectAttempt++;
      window.clearTimeout(connectTimer);
      clearResumeProbe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pageshow', onPageShow);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
      cancelAnimationFrame(wheelFrame);
      zoomRevision.current++;
      pendingZoom.current = 0;
      markerRef.current?.dispose();
      scrollLockRef.current.until = 0;
      detachTouch();
      clearPreviewTransform();
      el.removeEventListener('wheel', onTrustedWheel, { capture: true });
      el.removeEventListener('paste', onNativePaste, true);
      el.removeEventListener('contextmenu', onContextMenu);
      rafWriter.dispose();
      rafWriterRef.current = null;
      frameFreezer.dispose();
      cursorDisp.dispose();
      scrollDisp.dispose();
      bufferDisp.dispose();
      ro.disconnect();
      dataDisp.dispose();
      links.dispose();
      retireSocket();
      termRef.current = null;
      fitRef.current = null;
      // Neutralize xterm's pending post-open setTimeout(() => viewport.syncScrollArea()) before dispose()
      // so React StrictMode dev double-invoke never crashes inside Viewport.syncScrollArea reading _renderService.dimensions
      const core = (term as unknown as {
        _core?: { viewport?: { syncScrollArea?: (immediate?: boolean) => void } };
      })._core;
      if (core?.viewport) {
        core.viewport.syncScrollArea = () => {};
      }
      disposeImages();
      try {
        webglAddon?.dispose();
      } catch {
        // @xterm/addon-webgl can throw reading _isDisposed on teardown
      }
      try {
        term.dispose();
      } catch {
        // Guard React unmount from xterm addon teardown errors
      }
    };
  }, [terminalId]);

  useEffect(() => {
    const onSettingsUpdated = (ev: Event) => {
      const next = (ev as CustomEvent<TakoSettings>).detail;
      const term = termRef.current;
      if (!next || !term) return;
      const isMobileNow = window.innerWidth < 768;
      term.options.fontFamily = resolveTerminalFontFamily(next.fontFamily, isMobileNow);
      term.options.cursorStyle = next.cursorStyle;
      term.options.cursorInactiveStyle = next.cursorStyle === 'block' ? 'outline' : next.cursorStyle;
      term.options.cursorBlink = next.cursorBlink;
      term.options.scrollback = isMobileNow ? next.scrollbackMobile : next.scrollbackDesktop;
      const targetFont = zoomPreference(terminalId, next).size;
      if (Math.abs(targetFont - fontSizeRef.current) >= 0.1) {
        applyFontSize(targetFont, false);
      } else if (!containerRef.current?.style.transform) {
        syncResizeIfController();
      }
    };
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => window.removeEventListener('tako:settings-updated', onSettingsUpdated);
  }, [terminalId]);

  useEffect(() => {
    if (active && termRef.current) {
      if (window.innerWidth >= 768) {
        termRef.current.focus();
      }
      const raf = requestAnimationFrame(() => {
        syncResizeIfController();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [active]);

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const flashControlTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashControlTimerRef.current !== null) {
        window.clearTimeout(flashControlTimerRef.current);
      }
    };
  }, []);

  const resetLiveInput = () => {
    livePrevRef.current = '';
    setLiveValue('');
  };

  const sendRawSequence = (seq: string, userInput = true, binary = false) => {
    // Viewer/replay responses to CLI queries must never reclaim control or get
    // injected into the live prompt by a second terminal emulator.
    // In particular, a replayed CPR (ESC[1;1R) becomes F3 in system ConPTY,
    // which opens Codex's transcript search without any user key press.
    if (!userInput && (roleRef.current !== 'controller' || replayingRef.current)) return;
    if (!userInput) {
      // ConPTY's VT input parser can turn
      // duplicate/late browser replies into keys (CPR => F3) or prompt text.
      // Keep these out of stdin; the host decides whether its PTY needs them.
      if (wsRef.current?.readyState === WebSocket.OPEN)
        wsRef.current.send(JSON.stringify({ type: 'terminal_response', data: seq }));
      return;
    }
    if (roleRef.current !== 'controller') {
      // On mobile, deliberate typing automatically reclaims control from Desktop (matching reference UX).
      if (clientDeviceRef.current === 'mobile') {
        void handleTakeControl(true).then(() => {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(encodeTerminalInput(seq, binary));
          }
        });
        return;
      }
      setFlashTakeControl(true);
      if (flashControlTimerRef.current !== null) {
        window.clearTimeout(flashControlTimerRef.current);
      }
      flashControlTimerRef.current = window.setTimeout(() => {
        flashControlTimerRef.current = null;
        setFlashTakeControl(false);
      }, 600);
      return;
    }
    if (mobileUserPanPxRef.current !== 0) {
      mobileUserPanPxRef.current = 0;
      syncMobileKeyboardShift();
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(encodeTerminalInput(seq, binary));
    }
  };

  const [modifiers, setModifiers] = useState<ActiveModifiers>({
    shift: 'off',
    ctrl: 'off',
    alt: 'off',
  });
  const modifiersRef = useRef(modifiers);
  modifiersRef.current = modifiers;
  const lastModTapRef = useRef<Record<ModifierName, number>>({ shift: 0, ctrl: 0, alt: 0 });

  const handleToggleModifier = (name: ModifierName) => {
    const now = Date.now();
    const isDoubleTap = now - lastModTapRef.current[name] <= 350;
    lastModTapRef.current[name] = now;
    setModifiers((prev) => {
      const cur = prev[name];
      let next: 'off' | 'once' | 'locked';
      if (cur === 'locked') {
        next = 'off';
      } else if (cur === 'once') {
        next = isDoubleTap ? 'locked' : 'off';
      } else {
        next = 'once';
      }
      return { ...prev, [name]: next };
    });
  };

  const clearOnceModifiers = () => {
    setModifiers((prev) => {
      if (prev.shift !== 'once' && prev.ctrl !== 'once' && prev.alt !== 'once') {
        return prev;
      }
      return {
        shift: prev.shift === 'once' ? 'off' : prev.shift,
        ctrl: prev.ctrl === 'once' ? 'off' : prev.ctrl,
        alt: prev.alt === 'once' ? 'off' : prev.alt,
      };
    });
  };

  const dismissMobileKeyboard = () => {
    liveInputRef.current?.blur();
    termRef.current?.blur();
    const helperTa = containerRef.current?.querySelector('.xterm-helper-textarea') as HTMLElement | null;
    helperTa?.blur();
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && typeof activeEl.blur === 'function') {
      activeEl.blur();
    }
    setMobileKbOpen(false);
  };

  const handleToggleMobileDisplayMode = () => {
    const nextMode: 'phone' | 'desktop' = mobileDisplayModeRef.current === 'phone' ? 'desktop' : 'phone';
    const term = termRef.current;
    if (!term) return;
    // A mode change rewraps the same buffer and can trigger a delayed CLI transcript redraw.
    if (!pendingZoom.current) {
      const top = wrapperRef.current?.getBoundingClientRect().top;
      const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      const fraction = top !== undefined && screen?.height
        ? Math.max(0, Math.min(1, (top - screen.top) / screen.height))
        : 0;
      captureScroll(term, fraction, top);
    }
    zoomRevision.current++;
    pendingZoom.current = 0;
    clearPreviewTransform();
    renderedFontSizeRef.current = fontSizeRef.current;
    term.options.fontSize = fontSizeRef.current;
    desktopZoomRef.current = 1;
    desktopRenderZoomRef.current = 1;
    setDesktopZoom(1);
    mobileDisplayModeRef.current = nextMode;
    setMobileDisplayMode(nextMode);
    requestDisplayMode(nextMode);
    lastSentSizeRef.current = { cols: 0, rows: 0 };
    layoutFixedGrid();
    if (nextMode === 'phone') syncResizeIfController();
    enforceLockedScroll(term);
  };

  const handleLiveChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const raw = e.target.value;
    const mods = modifiersRef.current;
    const anyMod = mods.shift !== 'off' || mods.ctrl !== 'off' || mods.alt !== 'off';
    if (anyMod && raw.length > livePrevRef.current.length) {
      const added = raw.slice(livePrevRef.current.length);
      const ch = added[added.length - 1];
      if (ch && ch !== '\n' && ch !== '\r') {
        const encoded = encodeKeyCombo(ch, {
          ctrl: mods.ctrl !== 'off',
          alt: mods.alt !== 'off',
          shift: mods.shift !== 'off',
        });
        clearOnceModifiers();
        resetLiveInput();
        if (encoded) sendRawSequence(encoded);
        return;
      }
      clearOnceModifiers();
    }
    // If mobile virtual keyboard inserts a newline instead of firing Enter keydown
    if (raw.includes('\n')) {
      const cleaned = raw.replace(/\r?\n/g, '');
      const diff = computeTerminalDiff(livePrevRef.current, cleaned);
      if (diff) sendRawSequence(diff);
      resetLiveInput();
      sendRawSequence('\r');
      return;
    }
    const diff = computeTerminalDiff(livePrevRef.current, raw);
    livePrevRef.current = raw;
    setLiveValue(raw);
    if (diff) {
      sendRawSequence(diff);
    }
  };

  const handleLiveKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['+', '=', '-', '_', '0'].includes(e.key)) {
      e.preventDefault();
      changeZoom(e.key === '0' ? null : fontSizeRef.current + (['-', '_'].includes(e.key) ? -1 : 1));
      return;
    }
    const mods = modifiersRef.current;
    const anyMod = mods.shift !== 'off' || mods.ctrl !== 'off' || mods.alt !== 'off';
    if (e.key === 'Enter') {
      e.preventDefault();
      resetLiveInput();
      if (anyMod) {
        sendRawSequence(
          encodeKeyCombo('Enter', {
            ctrl: mods.ctrl !== 'off',
            alt: mods.alt !== 'off',
            shift: mods.shift !== 'off',
          }),
        );
        clearOnceModifiers();
      } else {
        sendRawSequence('\r');
      }
    } else if (e.key === 'Backspace' && livePrevRef.current === '') {
      e.preventDefault();
      if (anyMod) {
        sendRawSequence(
          encodeKeyCombo('Backspace', {
            ctrl: mods.ctrl !== 'off',
            alt: mods.alt !== 'off',
            shift: mods.shift !== 'off',
          }),
        );
        clearOnceModifiers();
      } else {
        sendRawSequence('\x7f');
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (anyMod) {
        sendRawSequence(
          encodeKeyCombo('Tab', {
            ctrl: mods.ctrl !== 'off',
            alt: mods.alt !== 'off',
            shift: mods.shift !== 'off',
          }),
        );
        clearOnceModifiers();
      } else {
        sendRawSequence('\t');
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      resetLiveInput();
      sendRawSequence('\x1b');
      if (anyMod) clearOnceModifiers();
    }
  };

  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [attachStatus, setAttachStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const attachStatusTimerRef = useRef<number | null>(null);
  const [termContextMenu, setTermContextMenu] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
  } | null>(null);

  const showAttachNotice = (kind: 'ok' | 'err', text: string) => {
    setAttachStatus({ kind, text });
    if (attachStatusTimerRef.current) window.clearTimeout(attachStatusTimerRef.current);
    attachStatusTimerRef.current = window.setTimeout(() => setAttachStatus(null), kind === 'err' ? 10_000 : 4000);
  };

  const uploadFilesArray = async (files: File[]) => {
    if (files.length === 0) return;
    const targetTerminal = termRef.current;
    setUploadingFiles(true);
    try {
      const waitForStream = async () => {
        const deadline = Date.now() + 12_000;
        while (wsRef.current?.readyState !== WebSocket.OPEN || replayingRef.current) {
          if (!targetTerminal || termRef.current !== targetTerminal) throw new Error('The terminal changed while attaching files. Select the images again in the intended terminal.');
          if (Date.now() >= deadline) throw new Error('The terminal is still reconnecting. Try attaching the images again once connected.');
          await new Promise(resolve => window.setTimeout(resolve, 50));
        }
      };
      await waitForStream();
      const res = await api.uploadTerminalFiles(terminalId, files);
      if (!targetTerminal || termRef.current !== targetTerminal)
        throw new Error('The terminal changed while uploading. Select the images again in the intended terminal.');
      const items = res.items ?? [];
      if (items.length !== files.length) throw new Error('The host did not confirm the uploaded files. Reconnect and try attaching the images again.');
      if (items.length > 0) {
        await waitForStream();
        resetLiveInput();
        if (roleRef.current !== 'controller') {
          if (clientDeviceRef.current !== 'mobile') throw new Error('Take control before attaching files.');
          await handleTakeControl(true);
        }
        await waitForStream();
        if (termRef.current !== targetTerminal || wsRef.current?.readyState !== WebSocket.OPEN)
          throw new Error('The terminal disconnected. Reconnect and select the images again.');
        wsRef.current.send(JSON.stringify({
          type: 'attachment_paste',
          chunks: terminalAttachmentPaste(items, targetTerminal.modes.bracketedPasteMode),
        }));
        const label =
          res.items.length === 1
            ? t('terminal.attachedSingle', 'Attached {{name}}', { name: res.items[0].name })
            : t('terminal.attachedMultiple', 'Attached {{count}} files', { count: res.items.length });
        showAttachNotice('ok', label);
      }
    } catch (err: any) {
      showAttachNotice('err', err?.message || t('terminal.uploadFailed', 'Upload failed'));
    } finally {
      setUploadingFiles(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await uploadFilesArray(Array.from(fileList));
  };

  const copySelectionToClipboard = async () => {
    const term = termRef.current;
    if (!term || !term.hasSelection()) return;
    const text = term.getSelection();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      term.clearSelection();
    } catch {
      // Fallback for non-HTTPS contexts
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        term.clearSelection();
      } catch {
        // ignore fallback error
      }
    }
  };

  const pasteLocalClipboardImage = () => {
    resetLiveInput();
    sendRawSequence('\x16 ');
  };

  const pasteFromClipboard = async () => {
    // Try rich clipboard first so pasted screenshots/images upload cleanly
    if (navigator.clipboard && 'read' in navigator.clipboard) {
      try {
        const items = await navigator.clipboard.read();
        const imageFiles: File[] = [];
        for (const item of items) {
          const imgType = item.types.find((tp) => tp.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
            imageFiles.push(new File([blob], `pasted-image.${ext}`, { type: imgType }));
          }
        }
        if (imageFiles.length > 0) {
          const h = window.location.hostname;
          const isLocal = h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === 'wails.localhost' || h === '';
          if (isLocal) {
            pasteLocalClipboardImage();
          } else {
            await uploadFilesArray(imageFiles);
          }
          return;
        }
      } catch {
        // Fall back to plain text readText()
      }
    }
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        resetLiveInput();
        if (termRef.current) {
          termRef.current.paste(txt);
        } else {
          sendRawSequence(txt);
        }
      }
    } catch {
      // Clipboard API requires secure context (HTTPS / localhost)
    }
  };

  const clipboardActionsRef = useRef({
    copySelection: copySelectionToClipboard,
    pasteFromClipboard,
    uploadFiles: uploadFilesArray,
    sendCtrlV: pasteLocalClipboardImage,
  });
  clipboardActionsRef.current = {
    copySelection: copySelectionToClipboard,
    pasteFromClipboard,
    uploadFiles: uploadFilesArray,
    sendCtrlV: pasteLocalClipboardImage,
  };



  const contextMenuRef = useRef<HTMLDivElement>(null);


  const handleMobilePaste = async () => {
    await pasteFromClipboard();
  };

  const handleTakeControl = async (withFit: boolean) => {
    let fitPayload: { cols: number; rows: number } | undefined;
    // The desktop viewer still has phone geometry. Let the server restore the last
    // desktop grid, then fit the visible desktop pane once ownership is confirmed.
    if (withFit && mobileDisplayModeRef.current === 'phone' && clientDeviceRef.current === 'mobile' && active && fitRef.current && termRef.current) {
      fitPayload = proposeTerminalDims(termRef.current, fitRef.current);
    }
    await api.takeControl(terminalId, fitPayload, clientDeviceRef.current);
    if (active && clientDeviceRef.current === 'desktop') {
      termRef.current?.focus();
    }
  };

  // Support "Restore all" (held-fit only, never cutting an active phone) and "Take back all"
  // Backend handles all terminals (including unmounted tabs); mounted desktop panes refit cleanly.
  useEffect(() => {
    if (clientDeviceRef.current !== 'desktop') return;
    const onPhoneFitAction = (ev: Event) => {
      const mode = (ev as CustomEvent<{ mode?: 'restore-all' | 'take-back-all' }>).detail?.mode;
      if (mode === 'restore-all') {
        if (heldAtPhoneFitRef.current && controllerDeviceRef.current !== 'mobile') {
          void handleTakeControl(true);
        }
      } else if (mode === 'take-back-all') {
        if (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current) {
          void handleTakeControl(true);
        }
      }
    };
    window.addEventListener('tako:phone-fit-action', onPhoneFitAction);
    return () => window.removeEventListener('tako:phone-fit-action', onPhoneFitAction);
  }, [terminalId, active]);

  const showMobileDriverOverlay =
    clientDeviceRef.current === 'desktop' &&
    connState !== 'exited' &&
    (controllerDevice === 'mobile' || heldAtPhoneFit);

  return (
    <div
      className="relative flex flex-col h-full w-full bg-[#282c34]"
      data-terminal-align={clientDeviceRef.current === 'desktop' && (role === 'viewer' || controllerDevice === 'mobile' || heldAtPhoneFit) ? 'left' : undefined}
      style={{ display: active ? 'flex' : 'none' }}
    >
      <RetainedOverlay>{linkRequest && <TerminalLinkMenu key={`${linkRequest.link.target}:${linkRequest.x}:${linkRequest.y}`} request={linkRequest} onClose={() => setLinkRequest(null)} onOpenFile={onOpenFile} onOpenFolder={onOpenFolder} focusTerminal={() => termRef.current?.focus()} />}</RetainedOverlay>
      {role === 'viewer' && !showMobileDriverOverlay && connState !== 'exited' && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-white/[0.07] bg-[#171717] px-2 text-xs">
          <div className="flex min-h-8 items-center gap-1.5 pl-1 text-[#d4d4d4]">
            <Eye aria-hidden="true" className="size-3.5 text-[#a3a3a3]" />
            <span>{t('terminal.viewOnlyLabel', 'View only')}</span>
            <span className="ml-0.5 font-mono text-[11px] tabular-nums text-[#a3a3a3]">
              {dims.cols}&times;{dims.rows}
            </span>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => handleTakeControl(false)}
              className="group inline-flex h-11 items-center rounded-lg focus-visible:outline-2 focus-visible:outline-white md:h-9"
            >
              <span className={`inline-flex h-7 items-center rounded-lg px-2.5 font-medium transition-colors motion-reduce:transition-none ${flashTakeControl
                ? 'bg-[#f0f0f0] text-[#171717]'
                : 'bg-[#262626] text-[#f0f0f0] group-hover:bg-[#333] group-active:bg-[#404040]'}`}>
                {t('terminal.takeControl', 'Take control')}
              </span>
            </button>
            <button
              type="button"
              title={t('terminal.fitControl', 'Take control and fit to this screen')}
              aria-label={t('terminal.fitControl', 'Take control and fit to this screen')}
              onClick={() => handleTakeControl(true)}
              className="inline-flex size-11 items-center justify-center rounded-lg text-[#bdbdbd] hover:bg-white/[0.06] hover:text-white active:bg-white/10 focus-visible:outline-2 focus-visible:outline-white md:size-9"
            >
              <Maximize2 aria-hidden="true" className="size-4" />
            </button>
          </div>
        </div>
      )}

      {connState === 'reconnecting' && (
        <div className="flex items-center gap-2 px-3 py-1 text-xs bg-amber-950/60 border-b border-amber-800/60 text-amber-300">
          <RefreshCw className="w-3 h-3 animate-spin" /> {t('terminal.reconnecting', 'Reconnecting to terminal...')}
        </div>
      )}

      <div
        className="flex-1 min-h-0 w-full relative overflow-hidden"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('application/x-tako-files') || e.dataTransfer.types.includes('text/plain')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={(e) => {
          const term = termRef.current;
          if (!term) return;
          const rawInternal = e.dataTransfer.getData('application/x-tako-files');
          if (rawInternal) {
            e.preventDefault();
            e.stopPropagation();
            try {
              const parsed = JSON.parse(rawInternal) as { cwd?: string; paths?: string[] };
              if (Array.isArray(parsed.paths) && parsed.paths.length > 0) {
                const base = (parsed.cwd || '').replace(/[\\/]+$/, '');
                const formatted = parsed.paths
                  .map((p) => {
                    const full = base ? `${base}/${p}` : p;
                    return formatShellQuotedPath(full);
                  })
                  .join(' ');
                if (formatted) {
                  term.focus();
                  term.paste(`${formatted} `);
                }
              }
            } catch {
              // ignore malformed internal payload
            }
            return;
          }
          const plain = e.dataTransfer.getData('text/plain');
          if (plain && !e.dataTransfer.files?.length) {
            e.preventDefault();
            e.stopPropagation();
            term.focus();
            term.paste(plain);
          }
        }}
      >
        <div ref={wrapperRef} className="absolute inset-0 overflow-hidden">
          <div ref={containerRef} className="absolute top-0 left-0 right-0 h-full overflow-hidden" style={{ touchAction: 'none' }} />
        </div>
        {showMobileDriverOverlay && (
          <MobileDriverOverlay
            mode={controllerDevice === 'mobile' ? 'driving' : 'held'}
            driverClientId={controllerDevice === 'mobile' ? (controllerClientId || null) : null}
            onAction={() => handleTakeControl(true)}
            onAllAction={async () => {
              const isDriving = controllerDevice === 'mobile';
              await api.phoneControlAll(isDriving ? 'take_back_all' : 'restore_all');
              window.dispatchEvent(
                new CustomEvent('tako:phone-fit-action', {
                  detail: {
                    mode: isDriving ? 'take-back-all' : 'restore-all',
                  },
                }),
              );
            }}
          />
        )}
        {zoomHudSize !== null && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full bg-zinc-900/90 border border-zinc-700/80 text-zinc-100 text-xs font-mono shadow-lg backdrop-blur-xs">
            {zoomHudSize}{zoomHudIsPercent ? '%' : 'px'}
          </div>
        )}
        {mobileDisplayMode === 'desktop' && desktopZoom > 1.01 && (
          <button type="button" onClick={() => setDesktopScale(1)} className="absolute right-3 top-3 z-20 rounded-md border border-white/10 bg-[#262626] px-3 py-1.5 text-xs text-white shadow-lg">
            Fit
          </button>
        )}
        {attachStatus && (
          <div
            className={`pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium shadow-lg backdrop-blur-md max-w-[90%] ${
              attachStatus.kind === 'ok'
                ? 'bg-[#1f1f1f]/95 border-white/[0.12] text-[#f0f0f0]'
                : 'bg-red-950/95 border-red-800/70 text-red-200'
            }`}
          >
            {attachStatus.kind === 'ok' && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
            <span className="truncate">{attachStatus.text}</span>
          </div>
        )}
        <RetainedOverlay>{termContextMenu && (
          <MenuSurface ref={contextMenuRef} role="menu" aria-label="Terminal actions" style={{ top: termContextMenu.y, left: termContextMenu.x }} onMouseDown={(e) => e.stopPropagation()} className="fixed z-50 w-44 rounded-[10px] p-1 tako-menu text-xs text-[#e5e5e5] space-y-0.5" onClose={()=>setTermContextMenu(null)} point={{x:termContextMenu.x,y:termContextMenu.y}} sideOffset={0}>
            <button
              type="button"
              disabled={!termContextMenu.hasSelection}
              onClick={() => {
                setTermContextMenu(null);
                void copySelectionToClipboard();
                termRef.current?.focus();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-white/14 disabled:opacity-40 disabled:hover:bg-transparent text-left cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Copy className="size-3.5 text-[#acacac]" />
                <span>{t('terminal.copy', 'Copy')}</span>
              </span>
              <span className="text-[10px] text-[#737373] font-mono">Ctrl+C</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTermContextMenu(null);
                void pasteFromClipboard();
                termRef.current?.focus();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-white/14 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <ClipboardPaste className="size-3.5 text-[#acacac]" />
                <span>{t('terminal.paste', 'Paste')}</span>
              </span>
              <span className="text-[10px] text-[#737373] font-mono">Ctrl+V</span>
            </button>
            <div className="-mx-1 my-1 h-px bg-white/10" />
            <button
              type="button"
              onClick={() => {
                setTermContextMenu(null);
                termRef.current?.selectAll();
                termRef.current?.focus();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-white/14 text-left cursor-pointer"
            >
              <span>{t('terminal.selectAll', 'Select All')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTermContextMenu(null);
                termRef.current?.clear();
                termRef.current?.focus();
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-white/14 text-[#acacac] hover:text-[#f0f0f0] text-left cursor-pointer"
            >
              <Trash2 className="size-3.5" />
              <span>{t('terminal.clear', 'Clear')}</span>
            </button>
            <button type="button" onClick={() => {setTermContextMenu(null);termRef.current?.reset();termRef.current?.focus();}} className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-white/14">Reset Terminal</button>
            {onRename && <button type="button" onClick={() => {setTermContextMenu(null);onRename();}} className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-white/14">Rename Terminal</button>}
            {onSplit && <><div className="-mx-1 my-1 h-px bg-white/10" /><button type="button" onClick={() => {setTermContextMenu(null);onSplit('vertical');}} className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-white/14">Split Terminal Right</button><button type="button" onClick={() => {setTermContextMenu(null);onSplit('horizontal');}} className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-white/14">Split Terminal Down</button></>}
            <button type="button" onClick={() => {void navigator.clipboard.writeText(terminalId).catch(error => showAttachNotice('err', String(error)));setTermContextMenu(null);}} className="w-full rounded-md px-2.5 py-1.5 text-left hover:bg-white/14">Copy Terminal ID</button>
          </MenuSurface>
        )}</RetainedOverlay>
        {showScrollBottom && (
          <button
            type="button"
            onClick={() => {
              scrollLockRef.current.until = 0;
              termRef.current?.scrollToBottom();
              setShowScrollBottom(false);
            }}
            title={t('terminal.scrollToBottomTooltip', 'Scroll to bottom')}
            aria-label={t('terminal.scrollToBottomTooltip', 'Scroll to bottom')}
            className="absolute right-3 bottom-3 z-20 p-2 rounded-full bg-zinc-900/90 hover:bg-[#333] text-zinc-200 hover:text-white border border-zinc-700 shadow-lg backdrop-blur-xs cursor-pointer"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Mobile Bottom Dock: Accessory Key Bar + Live Input + Attach + Voice */}
      <MobileTerminalDock
        terminalId={terminalId}
        canSend={connState !== 'exited'}
        kbOpen={mobileKbOpen}
        onDismissKeyboard={dismissMobileKeyboard}
        displayMode={mobileDisplayMode}
        onToggleDisplayMode={handleToggleMobileDisplayMode}
        onZoom={(step) => {
          if (mobileDisplayModeRef.current === 'desktop') {
            setDesktopScale(step === 0 ? 1 : desktopZoomRef.current * (step > 0 ? 1.15 : 1 / 1.15));
          } else {
            changeZoom(step === 0 ? null : fontSizeRef.current + step);
          }
        }}
        agentCommand={agentCommand}
        agentTitle={agentTitle}
        activityState={activityState}
        modifiers={modifiers}
        onToggleModifier={handleToggleModifier}
        onClearOnceModifiers={clearOnceModifiers}
        onSendSequence={(seq, shouldReset) => {
          if (shouldReset) resetLiveInput();
          sendRawSequence(seq);
        }}
        onPaste={handleMobilePaste}
        liveValue={liveValue}
        liveInputRef={liveInputRef}
        onLiveChange={handleLiveChange}
        onLiveKeyDown={handleLiveKeyDown}
        uploadingFiles={uploadingFiles}
        onUploadFiles={handleUploadFiles}
        onNotify={showAttachNotice}
      />
    </div>
  );
});
