import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { p2pSession } from '@tako/remote/p2pSession';
import { HubPortalScreen } from './components/HubPortalScreen';

export function HubApp() {
  const [state, setState] = useState(() => p2pSession.getState());
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadErrorDetail, setLoadErrorDetail] = useState('');
  const [assets, setAssets] = useState<
    Record<string, { loaded: number; complete: boolean; cached: boolean }>
  >({});
  const frame = useRef<HTMLIFrameElement>(null);
  const [workspaceVisible, setWorkspaceVisible] = useState(true);
  const target = useRef<Record<string, string> | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      setWorkspaceVisible(true);
      const next = (event as CustomEvent).detail;
      if (next?.hostId === p2pSession.getState().host?.id && frame.current?.contentWindow && !loading) {
        frame.current.contentWindow.postMessage({ type: 'TAKO_OPEN_WORKSPACE', ...next }, location.origin);
        target.current = null;
      } else target.current = next;
    };
    window.addEventListener('tako:open-workspace', open);
    return () => window.removeEventListener('tako:open-workspace', open);
  }, [loading]);
  useEffect(() => p2pSession.subscribe(setState), []);
  const showWorkspace =
    !!state.hostUiUrl && (state.phase === 'connected' || state.phase === 'reconnecting');
  useEffect(() => {
    const open = () => setWorkspaceVisible(true);
    window.addEventListener('tako:show-workspace', open);
    return () => window.removeEventListener('tako:show-workspace', open);
  }, []);
  useEffect(() => {
    if (!showWorkspace) setWorkspaceVisible(true);
  }, [showWorkspace]);
  useEffect(() => {
    const holder = window as Window & { takoAndroidBack?: () => boolean };
    holder.takoAndroidBack = () => {
      if ((!showWorkspace || !workspaceVisible) && document.querySelector('[role="dialog"][aria-modal="true"]')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      if (!showWorkspace || !workspaceVisible) return false;
      try {
        const child = frame.current?.contentWindow as (Window & { takoHandleBack?: () => boolean }) | null;
        if (child?.takoHandleBack?.()) return true;
      } catch { /* Return to Feed if the workspace is still loading. */ }
      setWorkspaceVisible(false);
      window.dispatchEvent(new Event('tako:show-feed'));
      return true;
    };
    return () => { delete holder.takoAndroidBack; };
  }, [showWorkspace, workspaceVisible]);
  useLayoutEffect(() => {
    if (!showWorkspace) return;
    setLoading(true);
    setLoadError(false);
    setLoadErrorDetail('');
    setAssets({});
    let waiting = true;
    let disposed = false;
    let diagnosing = false;
    const diagnoseLoadError = () => {
      if (diagnosing) return;
      diagnosing = true;
      const workerProbe = new Promise<boolean>(resolve => {
        const controller = navigator.serviceWorker?.controller;
        if (!controller) { resolve(true); return; }
        const channel = new MessageChannel();
        const timer = window.setTimeout(() => { channel.port1.close(); resolve(false); }, 1500);
        channel.port1.onmessage = event => {
          window.clearTimeout(timer);
          channel.port1.close();
          resolve(event.data?.fetch_probe === true);
        };
        try { controller.postMessage({ type: 'TAKO_SW_HELLO' }, [channel.port2]); }
        catch { window.clearTimeout(timer); channel.port1.close(); resolve(false); }
      });
      void workerProbe.then(async supported => {
        if (disposed) return;
        // An older worker does not serve the probe URL. Do not mistake that
        // for DevTools bypass while an updated Hub is activating its worker.
        if (!supported) {
          setLoadErrorDetail('The Hub Service Worker could not verify request routing. Close and reopen the Hub tab to load its latest worker, then retry.');
          return;
        }
        const response = await fetch('/__tako_worker_probe__', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
        if (disposed) return;
        setLoadErrorDetail(response.headers.get('X-Tako-Worker') === 'active'
          ? 'The PC interface could not finish loading. Check the PC connection, then retry.'
          : 'Browser requests are bypassing the Hub Service Worker. Turn off "Bypass for network" in DevTools → Application → Service Workers, then retry.');
        })
        .catch(() => {
          if (!disposed) setLoadErrorDetail('Could not check the Hub Service Worker. Check the connection and turn off "Bypass for network" in DevTools → Application → Service Workers before retrying.');
        });
    };
    const deadline = Date.now() + 120000;
    let timer: number;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => {
          waiting = false;
          setLoadError(true);
          setLoading(true);
          diagnoseLoadError();
        },
        Math.min(30000, Math.max(1, deadline - Date.now())),
      );
    };
    arm();
    const progress = (event: Event) => {
      if (
        waiting &&
        (event as CustomEvent).detail?.root === state.hostUiUrl?.replace(/index.html$/, '')
      ) {
        arm();
        const detail = (event as CustomEvent).detail;
        if (
          typeof detail.asset === 'string' &&
          Number.isFinite(detail.loaded) &&
          detail.loaded >= 0
        )
          setAssets((previous) => ({
            ...previous,
            [detail.asset]: {
              loaded: Math.max(previous[detail.asset]?.loaded || 0, detail.loaded),
              complete: !!detail.complete || !!previous[detail.asset]?.complete,
              cached: !!detail.cached,
            },
          }));
      }
    };
    const ready = (event: MessageEvent) => {
      if (
        event.origin !== location.origin ||
        event.source !== frame.current?.contentWindow ||
        !['TAKO_HOST_UI_READY', 'TAKO_HOST_UI_ERROR'].includes(event.data?.type) ||
        event.data.path !== state.hostUiUrl
      )
        return;
      window.clearTimeout(timer);
      if (event.data.type === 'TAKO_HOST_UI_ERROR') {
        waiting = false;
        setLoading(true);
        setLoadError(true);
        diagnoseLoadError();
        return;
      }
      waiting = false;
      setLoading(false);
      setLoadError(false);
      if (target.current?.hostId === state.host?.id) {
        frame.current?.contentWindow?.postMessage(
          { type: 'TAKO_OPEN_WORKSPACE', ...target.current },
          location.origin,
        );
        target.current = null;
      }
    };
    window.addEventListener('message', ready);
    window.addEventListener('tako:host-ui-progress', progress);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', ready);
      window.removeEventListener('tako:host-ui-progress', progress);
    };
  }, [showWorkspace, state.hostUiUrl, attempt]);
  const expected = Object.entries(state.hostUIAssets || {});
  const total = expected.reduce((sum, [, size]) => sum + size, 0);
  const received = expected.reduce(
    (sum, [asset, size]) =>
      sum + (assets[asset]?.complete ? size : Math.min(size, assets[asset]?.loaded || 0)),
    0,
  );
  const percent = total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : undefined;
  const files = Object.values(assets).filter((asset) => asset.complete).length;
  const bytes = Object.values(assets).reduce((sum, asset) => sum + asset.loaded, 0);
  const opening = percent === 100;
  const label = opening ? 'Opening workspace...' : 'Downloading the PC interface...';
  const unit = (total || bytes) >= 1_000_000 ? 'MB' : 'KB';
  const size = (value: number) =>
    (value / (unit === 'MB' ? 1_000_000 : 1_000)).toLocaleString(undefined, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  return (
    <>
      <div hidden={showWorkspace && workspaceVisible}>
        <HubPortalScreen p2pState={state} />
      </div>
      {showWorkspace && (
        <div className="hub-host-container" style={{ display: workspaceVisible ? undefined : 'none' }}>
          <iframe
            ref={frame}
            key={`${state.hostUiUrl}:${attempt}`}
            src={state.hostUiUrl}
            onLoad={() =>
              frame.current?.contentWindow?.postMessage(
                { type: 'TAKO_HOST_UI_PING' },
                location.origin,
              )
            }
            title={state.host?.name || 'Tako Remote'}
            className="hub-host-frame"
            allow="clipboard-read; clipboard-write"
          />
          {loading && (
            <div className="hub-host-loading" role="status">
              <div className="hub-download">
                <p className="hub-download-title">
                  {loadError ? 'Could not load the PC interface.' : label}
                </p>
                {loadError && loadErrorDetail && <p className="hub-download-caption mt-3" role="alert">{loadErrorDetail}</p>}
                {!loadError && (
                  <>
                    <div
                      className="hub-download-track"
                      role="progressbar"
                      aria-label="Downloading the PC interface"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                    >
                      <div
                        className={
                          percent === undefined
                            ? 'hub-download-fill hub-download-indeterminate'
                            : 'hub-download-fill'
                        }
                        style={{
                          transform: `scaleX(${percent === undefined ? 0.3 : percent / 100})`,
                        }}
                      />
                    </div>
                    <p className="hub-download-caption">
                      From {state.host?.name || 'PC'} ·{' '}
                      {total > 0
                        ? `${size(received)} of ${size(total)} ${unit}`
                        : `${size(bytes)} ${unit} · ${files} files ready`}
                    </p>
                    <p className="hub-download-detail">
                      {percent === undefined ? 'Preparing interface' : `${percent}%`}
                      {Object.values(assets).some((asset) => asset.cached)
                        ? ' · Using cached files'
                        : ''}
                    </p>
                  </>
                )}
              </div>
              {loadError && (
                <div className="flex gap-3 mt-4">
                  <button
                    className="hub-button hub-primary"
                    onClick={() => setAttempt((value) => value + 1)}
                  >
                    Retry
                  </button>
                  <button className="hub-button" onClick={() => p2pSession.disconnect()}>
                    Back to computers
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
