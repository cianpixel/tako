export interface DesktopBridge {
  RevealWorkspaceFile?(cwd: string, path: string): Promise<{ok: boolean}>;
  NewWorkspaceWindow?(transferId: string): Promise<string>;
  ListWorkspaceWindows?(): Promise<{ id: string; title: string }[]>;
  OpenBrowser?(url: string): Promise<string>;
  DesktopSession(): Promise<string>;
  StartupMark?(stage: string): Promise<void>;
  PickFolder(): Promise<string>;
  OpenURL(url: string): Promise<void>;
  ShowNotification(title: string, body: string, silent: boolean, id?: string): Promise<void>;
  UpdateStatus(): Promise<DesktopUpdateStatus>;
  DownloadUpdate(version: string): Promise<void>;
  InstallUpdate(): Promise<void>;
}
export interface DesktopUpdateStatus { state: 'idle' | 'downloading' | 'downloaded' | 'installing' | 'error'; version?: string; percent?: number; downloaded?: number; total?: number; error?: string }
declare global {
  interface Window {
    takoDesktop?: DesktopBridge;
  }
}

// Wails 3 raw messages keep native calls independent of the authenticated
// daemon's HTTP/WebSocket origin. Browser/Hub frames never get this bridge.
export function installDesktopBridge(): void {
  const windowsNative = (
    window as unknown as {
      chrome?: {
        webview?: {
          postMessage(message: string): void;
          postMessageWithAdditionalObjects?(message: string, files: File[]): void;
        };
      };
    }
  ).chrome?.webview;
  if (window.parent !== window || !/^http:\/\/(127\.0\.0\.1|localhost):(47821|5173)$/.test(location.origin)) return;
  const webkit = (window as unknown as { webkit?: { messageHandlers?: { external?: { postMessage(message: string): void } } } }).webkit?.messageHandlers?.external;
  const token = !windowsNative && webkit
    ? /^#tako-desktop=([a-f0-9]{64})$/.exec(location.hash)?.[1] || sessionStorage.getItem('tako-desktop-bridge')
    : undefined;
  const native = windowsNative || (webkit && token ? {
    postMessage(message: string) {
      webkit.postMessage(message === 'wails:runtime:ready' ? message : `tako-linux:${token}:${message}`);
    },
    postMessageWithAdditionalObjects: undefined,
  } : undefined);
  if (!native) return;
  if (!windowsNative && token) {
    sessionStorage.setItem('tako-desktop-bridge', token);
    history.replaceState(null, '', location.pathname + location.search);
  }
  let sequence = 0;
  const pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void; timer: number }
  >();
  const call = (method: string, args: unknown[] = [], timeoutMs = 120000) =>
    new Promise<unknown>((resolve, reject) => {
      const id = `${Date.now()}-${++sequence}`;
      const timer = window.setTimeout(() => {
        pending.delete(id);
        reject(new Error('Desktop request timed out'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        native.postMessage('tako:desktop:' + JSON.stringify({ id, method, args }));
      } catch (error) {
        pending.delete(id);
        window.clearTimeout(timer);
        reject(error);
      }
    });
  window.addEventListener('tako:desktop-response', (event) => {
    const message = (event as CustomEvent).detail;
    const request = pending.get(message?.id);
    if (!request) return;
    pending.delete(message.id);
    window.clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message.value);
  });
  // This page is served by the daemon, so Wails does not inject its runtime.
  // Release its queued ExecJS responses before the first authentication call.
  native.postMessage('wails:runtime:ready');
  window.takoDesktop = {
    RevealWorkspaceFile: (cwd, path) => call('RevealWorkspaceFile', [cwd, path]) as Promise<{ok: boolean}>,
    NewWorkspaceWindow: (id) => call('NewWorkspaceWindow', [id]) as Promise<string>,
    ListWorkspaceWindows: () => call('ListWorkspaceWindows') as Promise<{ id: string; title: string }[]>,
    OpenBrowser: (url) => call('OpenBrowser', [url]) as Promise<string>,
    DesktopSession: () => call('DesktopSession', [], 15000) as Promise<string>,
    StartupMark: stage => call('StartupMark', [stage]) as Promise<void>,
    PickFolder: () => call('PickFolder') as Promise<string>,
    OpenURL: (url) => call('OpenURL', [url]) as Promise<void>,
    UpdateStatus: () => call('UpdateStatus') as Promise<DesktopUpdateStatus>,
    DownloadUpdate: (version) => call('DownloadUpdate', [version]) as Promise<void>,
    InstallUpdate: () => call('InstallUpdate') as Promise<void>,
    ShowNotification: (title, body, silent, id = '') =>
      call('ShowNotification', [title, body, silent, id]) as Promise<void>,
  };
  // Wails 3 resolves these File objects to native paths before notifying Go.
  document.addEventListener(
    'drop',
    (event) => {
      const files = Array.from(event.dataTransfer?.files || []);
      if (!files.length || !native.postMessageWithAdditionalObjects) return;
      event.preventDefault();
      native.postMessageWithAdditionalObjects(`file:drop:${event.clientX}:${event.clientY}`, files);
    },
    true,
  );
}
