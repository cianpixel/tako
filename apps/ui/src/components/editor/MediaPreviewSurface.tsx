import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ExternalLink, FolderOpen, Film, Music2 } from 'lucide-react';
import { api } from '../../api/client';
import { isAudioFile, splitPathDisplay } from './syntax';

interface PlaybackStateEntry {
  currentTime: number;
  playbackRate: number;
}

const MAX_PLAYBACK_CACHE = 40;
const playbackCache = new Map<string, PlaybackStateEntry>();

const VOLUME_STORAGE_KEY = 'tako.media.volume';
const MUTED_STORAGE_KEY = 'tako.media.muted';

function readSavedVolume(): { volume: number; muted: boolean } {
  try {
    const rawVol = localStorage.getItem(VOLUME_STORAGE_KEY);
    const rawMuted = localStorage.getItem(MUTED_STORAGE_KEY);
    const parsed = rawVol !== null ? Number(rawVol) : 1;
    const volume = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 1;
    return { volume, muted: rawMuted === '1' };
  } catch {
    return { volume: 1, muted: false };
  }
}

function saveVolumePref(volume: number, muted: boolean): void {
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(Math.min(1, Math.max(0, volume))));
    localStorage.setItem(MUTED_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage quota errors
  }
}

function rememberPlayback(cacheKey: string, entry: PlaybackStateEntry): void {
  playbackCache.delete(cacheKey);
  playbackCache.set(cacheKey, entry);
  while (playbackCache.size > MAX_PLAYBACK_CACHE) {
    const oldest = playbackCache.keys().next().value;
    if (!oldest) break;
    playbackCache.delete(oldest);
  }
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export interface MediaPreviewSurfaceProps {
  cwd: string;
  filePath: string;
  src?: string;
}

export const MediaPreviewSurface: React.FC<MediaPreviewSurfaceProps> = ({ cwd, filePath, src }) => {
  const isAudio = isAudioFile(filePath);
  const mediaUrl = useMemo(() => src || api.workspaceFileRawUrl(cwd, filePath), [cwd, filePath, src]);
  const cacheKey = useMemo(
    () => `${cwd.replace(/\\/g, '/')}::${filePath.replace(/\\/g, '/')}`,
    [cwd, filePath],
  );
  const { fileName } = useMemo(() => splitPathDisplay(filePath), [filePath]);
  const extUpper = useMemo(() => (fileName.split('.').pop() || '').toUpperCase(), [fileName]);

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const syncingPrefsRef = useRef(false);

  const [loadError, setLoadError] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(() => playbackCache.get(cacheKey)?.playbackRate ?? 1);

  useEffect(() => {
    setLoadError(false);
    setDuration(null);
    setVideoDims(null);
    setPlaybackRate(playbackCache.get(cacheKey)?.playbackRate ?? 1);
  }, [cacheKey, mediaUrl]);

  useEffect(() => {
    return () => {
      const el = mediaRef.current;
      if (!el) return;
      if (Number.isFinite(el.currentTime) && el.currentTime > 0) {
        rememberPlayback(cacheKey, {
          currentTime: el.currentTime,
          playbackRate: el.playbackRate || 1,
        });
      }
    };
  }, [cacheKey]);

  const handleLoadedMetadata = (el: HTMLMediaElement) => {
    syncingPrefsRef.current = true;
    try {
      const { volume, muted } = readSavedVolume();
      el.volume = volume;
      el.muted = muted;
      const saved = playbackCache.get(cacheKey);
      if (saved) {
        if (Number.isFinite(saved.playbackRate) && saved.playbackRate > 0) {
          el.playbackRate = saved.playbackRate;
          setPlaybackRate(saved.playbackRate);
        }
        if (
          Number.isFinite(saved.currentTime) &&
          saved.currentTime > 0 &&
          (!Number.isFinite(el.duration) || saved.currentTime < el.duration - 0.25)
        ) {
          el.currentTime = saved.currentTime;
        }
      }
    } finally {
      syncingPrefsRef.current = false;
    }

    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDuration(el.duration);
    }
    if (el instanceof HTMLVideoElement && el.videoWidth > 0 && el.videoHeight > 0) {
      setVideoDims({ w: el.videoWidth, h: el.videoHeight });
    }
  };

  const handleVolumeChange = (el: HTMLMediaElement) => {
    if (syncingPrefsRef.current) return;
    saveVolumePref(el.volume, el.muted);
  };

  const handleTimeOrRateUpdate = (el: HTMLMediaElement) => {
    setPlaybackRate(el.playbackRate || 1);
    rememberPlayback(cacheKey, {
      currentTime: Number.isFinite(el.currentTime) ? el.currentTime : 0,
      playbackRate: el.playbackRate || 1,
    });
  };

  const cyclePlaybackRate = () => {
    const rates = [0.75, 1, 1.25, 1.5, 2];
    const idx = rates.findIndex((r) => Math.abs(r - playbackRate) < 0.01);
    const next = rates[(idx + 1) % rates.length];
    setPlaybackRate(next);
    if (mediaRef.current) {
      mediaRef.current.playbackRate = next;
      handleTimeOrRateUpdate(mediaRef.current);
    }
  };

  const openExternal = () => {
    void api.workspaceDesktopAction(cwd, [filePath], 'open').catch(() => {});
  };

  const revealInExplorer = () => {
    void api.workspaceReveal(cwd, filePath).catch(() => {});
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#141414] select-none">
      {/* Compact media toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] bg-[#181818] text-[11px] text-[#a3a3a3] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {isAudio ? (
            <Music2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          ) : (
            <Film className="w-3.5 h-3.5 text-purple-400 shrink-0" />
          )}
          <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-[#d4d4d8]">
            {extUpper || (isAudio ? 'AUDIO' : 'VIDEO')}
          </span>
          {videoDims && (
            <span className="font-mono text-[11px] text-[#8a8a8a]">
              {videoDims.w} × {videoDims.h}
            </span>
          )}
          {duration !== null && (
            <span className="font-mono text-[11px] text-[#737373]">{formatDuration(duration)}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={cyclePlaybackRate}
            title="Cycle playback speed"
            className="h-6 px-2 inline-flex items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] font-mono text-[10.5px] text-[#d4d4d8] cursor-pointer"
          >
            {playbackRate}x
          </button>
          <button
            type="button"
            onClick={openExternal}
            title="Open in default system player"
            className="h-6 px-2 inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] text-[11px] text-[#d4d4d8] cursor-pointer"
          >
            <ExternalLink className="w-3 h-3" />
            <span>Open App</span>
          </button>
        </div>
      </div>

      {/* Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-6 overflow-auto">
        {loadError ? (
          <div className="max-w-md w-full rounded-lg border border-white/[0.08] bg-[#191919] p-5 text-center space-y-3">
            <AlertCircle className="w-6 h-6 text-amber-400 mx-auto" />
            <div className="text-[13px] font-medium text-[#e5e5e5]">
              Cannot play this media format in the built-in viewer
            </div>
            <p className="text-[11.5px] text-[#8a8a8a] leading-relaxed">
              This file may use a codec (such as HEVC/ProRes) that requires your system media player.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={openExternal}
                className="h-7 px-3 inline-flex items-center gap-1.5 rounded-md bg-white/[0.1] hover:bg-white/[0.16] text-[11.5px] font-medium text-[#f5f5f5] cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open in Default App
              </button>
              <button
                type="button"
                onClick={revealInExplorer}
                className="h-7 px-3 inline-flex items-center gap-1.5 rounded-md border border-white/[0.1] hover:bg-white/[0.06] text-[11.5px] text-[#d4d4d8] cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Reveal in Explorer
              </button>
            </div>
          </div>
        ) : isAudio ? (
          <div className="w-full max-w-lg rounded-xl border border-white/[0.08] bg-[#191919] p-6 shadow-lg space-y-5">
            <div className="flex items-center gap-3.5">
              <div className="h-11 w-11 rounded-lg bg-sky-500/12 border border-sky-400/20 flex items-center justify-center shrink-0">
                <Music2 className="w-5 h-5 text-sky-400" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[#f0f0f0] truncate" title={fileName}>
                  {fileName}
                </div>
                <div className="text-[11px] text-[#737373] font-mono mt-0.5">
                  {extUpper || 'AUDIO'}
                  {duration !== null ? ` · ${formatDuration(duration)}` : ''}
                </div>
              </div>
            </div>
            <audio
              key={mediaUrl}
              ref={(el) => {
                mediaRef.current = el;
              }}
              src={mediaUrl}
              controls
              preload="metadata"
              onLoadedMetadata={(e) => handleLoadedMetadata(e.currentTarget)}
              onVolumeChange={(e) => handleVolumeChange(e.currentTarget)}
              onTimeUpdate={(e) => handleTimeOrRateUpdate(e.currentTarget)}
              onRateChange={(e) => handleTimeOrRateUpdate(e.currentTarget)}
              onError={() => setLoadError(true)}
              className="w-full"
            />
          </div>
        ) : (
          <video
            key={mediaUrl}
            ref={(el) => {
              mediaRef.current = el;
            }}
            src={mediaUrl}
            controls
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => handleLoadedMetadata(e.currentTarget)}
            onVolumeChange={(e) => handleVolumeChange(e.currentTarget)}
            onTimeUpdate={(e) => handleTimeOrRateUpdate(e.currentTarget)}
            onRateChange={(e) => handleTimeOrRateUpdate(e.currentTarget)}
            onError={() => setLoadError(true)}
            className="max-w-full max-h-full rounded-md bg-black shadow-xl outline-none"
          />
        )}
      </div>
    </div>
  );
};
