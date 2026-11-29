import type { Terminal } from '@xterm/xterm';
import { ImageAddon } from '@xterm/addon-image';

export function attachTerminalImages(term: Terminal, isMobile: boolean) {
  const images = new ImageAddon({
    sixelSupport: true,
    iipSupport: true,
    kittySupport: true,
    storageLimit: isMobile ? 16 : 64,
  });
  term.loadAddon(images);
  // The addon initializes its WASM decoder asynchronously and silently drops SIXEL
  // received before it finishes. Wait before replaying the websocket backlog.
  // This pinned-version adapter is needed because the addon exposes no ready API.
  const handler = (images as unknown as {
    _handlers: Map<string, { _dec?: unknown }>;
  })._handlers.get('sixel');
  const ready = new Promise<void>((resolve) => {
    const deadline = performance.now() + 3000;
    const check = () => {
      if (handler?._dec || performance.now() >= deadline) {
        resolve();
      } else {
        window.setTimeout(check, 5);
      }
    };
    check();
  });
  return { images, ready };
}
