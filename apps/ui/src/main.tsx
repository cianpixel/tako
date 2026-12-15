import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { markStartup } from './utils/startup';
import { WorkspaceErrorBoundary } from './components/WorkspaceErrorBoundary';
import './index.css';
import { installDesktopBridge } from './utils/desktopBridge';
import { authenticateDesktop } from './utils/desktopAuth';

installDesktopBridge();

function PCUIReady() {
  React.useEffect(() => {
    requestAnimationFrame(() => markStartup('ui-shell'));
    if (window.parent !== window) {
      window.dispatchEvent(new Event('tako:ui-ready'));
      window.parent.postMessage(
        { type: 'TAKO_HOST_UI_READY', path: window.location.pathname },
        window.location.origin,
      );
    }
  }, []);
  return null;
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        const status = (error as { status?: number } | null)?.status;
        if (status === 401 || status === 403) return false;
        return failureCount < 1;
      },
      refetchOnWindowFocus: false,
    },
  },
});

function DesktopConnection({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<'connecting' | 'ready' | 'error'>(() => window.takoDesktop ? 'connecting' : 'ready');
  const connect = React.useCallback(() => {
    setState('connecting');
    void authenticateDesktop().then(() => setState('ready'), () => setState('error'));
  }, []);
  React.useEffect(() => { if (window.takoDesktop) connect(); }, [connect]);
  if (state === 'ready') return children;
  const vi = /^vi\b/i.test(navigator.language);
  return <div style={{ display: 'grid', placeItems: 'center', height: '100vh', background: '#0a0a0a', color: '#acacac', font: '13px system-ui' }}>
    <div role="status" aria-live="polite">
      {state === 'connecting' ? (vi ? 'Đang kết nối với Tako…' : 'Connecting to Tako…') : <>
        <p>{vi ? 'Không thể kết nối với Tako.' : 'Could not connect to Tako.'}</p>
        <button type="button" onClick={connect} className="mt-3 rounded bg-white px-3 py-1.5 text-[#171717]">{vi ? 'Thử lại' : 'Try again'}</button>
      </>}
    </div>
  </div>;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><DesktopConnection>
    <QueryClientProvider client={queryClient}>
      <WorkspaceErrorBoundary>
        <App />
        <PCUIReady />
      </WorkspaceErrorBoundary>
    </QueryClientProvider>
  </DesktopConnection></React.StrictMode>,
);
