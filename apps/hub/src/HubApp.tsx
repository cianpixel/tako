import React, { useEffect, useRef, useState } from 'react';
import { p2pSession } from '@tako/remote/p2pSession';
import { HubPortalScreen } from './components/HubPortalScreen';

export function HubApp() {
  const [state, setState] = useState(() => p2pSession.getState());
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => p2pSession.subscribe(setState), []);
  const showWorkspace =
    !!state.hostUiUrl && (state.phase === 'connected' || state.phase === 'reconnecting');
  useEffect(() => {
    if (!showWorkspace) return;
    setLoading(true);
    setLoadError(false);
    const timer = window.setTimeout(() => setLoadError(true), 20000);
    const ready = (event: MessageEvent) => {
      if (
        event.origin !== location.origin ||
        event.source !== frame.current?.contentWindow ||
        event.data?.type !== 'TAKO_HOST_UI_READY' ||
        event.data.path !== state.hostUiUrl
      )
        return;
      window.clearTimeout(timer);
      setLoading(false);
      setLoadError(false);
    };
    window.addEventListener('message', ready);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', ready);
    };
  }, [showWorkspace, state.hostUiUrl, attempt]);
  if (!showWorkspace) return <HubPortalScreen p2pState={state} />;
  return (
    <div className="hub-host-container">
      <iframe
        ref={frame}
        key={`${state.hostUiUrl}:${attempt}`}
        src={state.hostUiUrl}
        title={state.host?.name || 'Tako Remote'}
        className="hub-host-frame"
        allow="clipboard-read; clipboard-write"
      />
      {loading && (
        <div className="hub-host-loading" role="status">
          <p>{loadError ? 'Could not load the PC interface.' : 'Loading the PC interface...'}</p>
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
  );
}
