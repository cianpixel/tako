import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { markStartup } from './utils/startup';
import { WorkspaceErrorBoundary } from './components/WorkspaceErrorBoundary';
import './index.css';
import { installDesktopBridge } from './utils/desktopBridge';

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

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <WorkspaceErrorBoundary>
        <App />
        <PCUIReady />
      </WorkspaceErrorBoundary>
    </QueryClientProvider>
  </React.StrictMode>,
);
