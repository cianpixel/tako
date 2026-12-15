import React, { useEffect, useRef, useState } from 'react';
import { HubPortalDialog } from './HubPortalDialog';
import { lockHubBackground } from './hubModalFocus';
import { CameraOff, Check, ChevronLeft, CircleAlert, Clipboard, Loader2, RefreshCw } from 'lucide-react';
import type { HubHostInfo } from '@tako/remote/hubStore';

export function HubQRScanner({
  onClose,
  onScan,
  onPaired,
  initialPaste = false,
  initialCode,
}: {
  onClose: () => void;
  onScan: (value: string, signal: AbortSignal) => Promise<HubHostInfo>;
  onPaired: (host: HubHostInfo) => void;
  initialPaste?: boolean;
  initialCode?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const scan = useRef(onScan);
  scan.current = onScan;
  const [attempt, setAttempt] = useState(0);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraId, setCameraId] = useState('');
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(true);
  const [pasteOpen, setPasteOpen] = useState(initialPaste);
  const [phase, setPhase] = useState<
    'scanning' | 'connecting' | 'connected' | 'error' | 'camera-off'
  >(initialCode ? 'connecting' : 'scanning');
  const [lastPasted, setLastPasted] = useState(initialPaste);
  const active = useRef<AbortController | null>(null);
  const pairedCallback = useRef(onPaired);
  pairedCallback.current = onPaired;
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!initialCode) return;
    const timer = window.setTimeout(() => void submit(initialCode, true), 0);
    return () => window.clearTimeout(timer);
  }, [initialCode]);
  async function submit(value: string, pasted: boolean) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLastPasted(pasted);
    setPasteOpen(false);
    setError('');
    setPhase('connecting');
    const timer = window.setTimeout(
      () =>
        controller.abort(
          new Error('Pairing timed out after 25 seconds. Try a new code from your computer.'),
        ),
      25000,
    );
    try {
      const host = await Promise.race([
        scan.current(value, controller.signal),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
            once: true,
          }),
        ),
      ]);
      controller.signal.throwIfAborted();
      window.clearTimeout(timer);
      setPhase('connected');
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      controller.signal.throwIfAborted();
      pairedCallback.current(host);
    } catch (failure) {
      if (
        !controller.signal.aborted ||
        (controller.signal.reason instanceof Error &&
          controller.signal.reason.name !== 'AbortError')
      ) {
        setError(failure instanceof Error ? failure.message : 'Could not pair. Try a new code.');
        setPhase('error');
      }
    } finally {
      window.clearTimeout(timer);
      if (active.current === controller) active.current = null;
    }
  }
  const closePaste = () => {
    if (initialPaste && phase === 'scanning') onClose();
    else setPasteOpen(false);
  };
  const retry = () => {
    setError('');
    setPhase('scanning');
    setAttempt((value) => value + 1);
  };
  const [code, setCode] = useState('');
  const pasteRef = useRef(false);
  pasteRef.current = pasteOpen;
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const releaseBackground = lockHubBackground();
    const previous = document.activeElement as HTMLElement | null;
    back.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (pasteRef.current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
      if (event.key === 'Tab') {
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>('.hub-scan-screen button:not(:disabled)'),
        );
        const target = event.shiftKey ? buttons.at(-1) : buttons[0];
        if (document.activeElement === (event.shiftKey ? buttons[0] : buttons.at(-1))) {
          event.preventDefault();
          target?.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      releaseBackground();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [onClose]);
  useEffect(() => {
    if (pasteOpen || phase !== 'scanning') return;
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const stop = () => {
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      if (video.current && video.current.srcObject === stream) video.current.srcObject = null;
    };
    const run = async () => {
      setError('');
      setStarting(true);
      try {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
          throw new Error('Open this Hub over HTTPS to use the camera.');
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: cameraId ? { deviceId: { exact: cameraId }, width: { ideal: 1280 } } : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
        });
        if (stopped || document.hidden) {
          stop();
          return;
        }
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const capabilities = track.getCapabilities() as MediaTrackCapabilities & { zoom?: { min: number } };
          if (capabilities.zoom && Number.isFinite(capabilities.zoom.min)) {
            try { await track.applyConstraints({ advanced: [{ zoom: capabilities.zoom.min } as MediaTrackConstraintSet] }); } catch { /* Zoom may be unavailable in this WebView. */ }
          }
        }
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          if (!stopped) setCameras(devices.filter((device) => device.kind === 'videoinput' && device.deviceId));
        } catch { /* The default camera remains usable. */ }
        const element = video.current!;
        element.srcObject = stream;
        await element.play();
        if (stopped) return;
        const { default: decode } = await import('jsqr');
        if (stopped) return;
        setStarting(false);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Camera scanning is unavailable in this browser.');
        const tick = () => {
          if (stopped) return;
          if (element.readyState >= 2 && element.videoWidth > 0) {
            const scale = Math.min(1, 800 / Math.max(element.videoWidth, element.videoHeight));
            canvas.width = Math.round(element.videoWidth * scale);
            canvas.height = Math.round(element.videoHeight * scale);
            context.drawImage(element, 0, 0, canvas.width, canvas.height);
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
            const result = decode(pixels.data, pixels.width, pixels.height);
            if (result?.data) {
              stop();
              void submit(result.data, false);
              return;
            }
          }
          timer = window.setTimeout(tick, 180);
        };
        tick();
      } catch (failure) {
        if (stopped) return;
        stop();
        setStarting(false);
        setPhase('camera-off');
        const name = failure instanceof DOMException ? failure.name : '';
        setError(
          name === 'NotAllowedError'
            ? 'Camera access was denied. Allow camera access in your browser settings, then try again.'
            : name === 'NotFoundError'
              ? 'No camera was found on this device.'
              : name === 'NotReadableError'
                ? 'The camera is busy. Close other apps using it, then try again.'
                : failure instanceof Error
                  ? failure.message
                  : 'Could not open the camera.',
        );
      }
    };
    const hidden = () => {
      if (document.hidden) stop();
      else setAttempt((value) => value + 1);
    };
    document.addEventListener('visibilitychange', hidden);
    void run();
    return () => {
      stopped = true;
      stop();
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [attempt, cameraId, onClose, pasteOpen, phase]);
  return (
    <>
      <section
        className="hub-scan-screen"
        role="dialog"
        aria-modal="true"
        aria-label="Scan pairing code"
        inert={pasteOpen}
      aria-hidden={pasteOpen || undefined}
      >
        <div className="hub-scan-content">
          <header className="hub-scan-navbar">
            <button
              ref={back}
              type="button"
              className="hub-scan-back"
              aria-label="Close dialog"
              onClick={onClose}
            >
              <ChevronLeft size={24} />
            </button>
            <span>{phase === 'scanning' ? 'Scan code' : ''}</span>
            <span className="hub-scan-back" />
          </header>
          {phase === 'connecting' || phase === 'connected' ? (
            <div className="hub-pair-state" role="status">
              {phase === 'connected' ? (
                <span className="hub-pair-success">
                  <Check size={23} />
                </span>
              ) : (
                <Loader2 size={30} className="animate-spin" />
              )}
              <p>{phase === 'connected' ? 'Connected' : 'Connecting...'}</p>
            </div>
          ) : phase === 'error' || phase === 'camera-off' ? (
            <div className="hub-pair-state">
              {phase === 'camera-off' ? (
                <CameraOff size={40} strokeWidth={1.4} />
              ) : (
                <CircleAlert size={40} strokeWidth={1.4} />
              )}
              <h2>{phase === 'camera-off' ? 'Camera is off' : "Couldn't pair"}</h2>
              <p role="alert">{error}</p>
              <div className="hub-pair-state-actions">
                <button
                  type="button"
                  className="hub-button hub-primary"
                  onClick={lastPasted && phase !== 'camera-off' ? () => setPasteOpen(true) : retry}
                >
                  {lastPasted && phase !== 'camera-off'
                    ? 'Paste code'
                    : phase === 'camera-off'
                      ? 'Allow camera'
                      : 'Try again'}
                </button>
                <button
                  type="button"
                  className="hub-button"
                  onClick={lastPasted && phase !== 'camera-off' ? retry : () => setPasteOpen(true)}
                >
                  {lastPasted && phase !== 'camera-off' ? 'Scan code' : 'Paste code'}
                </button>
              </div>
            </div>
          ) : (
            <div className="hub-camera-preview">
              <video ref={video} autoPlay muted playsInline aria-label="Camera preview" />
              {cameras.length > 1 && <button type="button" className="hub-camera-switch" aria-label="Switch camera" onClick={() => {
                const activeId = video.current?.srcObject instanceof MediaStream ? video.current.srcObject.getVideoTracks()[0]?.getSettings().deviceId : cameraId;
                const index = cameras.findIndex((camera) => camera.deviceId === activeId);
                setCameraId(cameras[(index + 1) % cameras.length].deviceId);
              }}><RefreshCw size={18} /> Switch camera</button>}
              <span className="hub-camera-guide" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <p
                role="status"
                className={`hub-camera-status ${!starting ? 'hub-camera-ready' : ''}`}
              >
                {starting ? 'Opening camera...' : 'Keep the QR code inside the frame.'}
              </p>
              <div className="hub-camera-foot">
                <p>Point at the code in Tako on your computer</p>
                <button
                  type="button"
                  className="hub-scan-paste"
                  onClick={() => {
                    setCode('');
                    setPasteOpen(true);
                  }}
                >
                  <Clipboard size={17} />
                  Paste code
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
      {pasteOpen && (
        <div className="hub-paste-layer">
          <HubPortalDialog
            layerClassName="hub-paste-dialog"
            title="Paste pairing code"
            description="Copy the code shown under the QR on your computer."
            variant="form"
            onClose={closePaste}
            onSubmit={(event) => {
              event.preventDefault();
              if (code.trim()) void submit(code.trim(), true);
            }}
            footer={
              <>
                <button type="button" className="hub-button" onClick={closePaste}>
                  Cancel
                </button>
                <button type="submit" className="hub-button hub-primary" disabled={!code.trim()}>
                  Save
                </button>
              </>
            }
          >
            <input
              className="hub-pair-code-input"
              aria-label="Pairing code"
              placeholder="Paste pairing link or code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </HubPortalDialog>
        </div>
      )}
    </>
  );
}
