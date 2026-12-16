import type { Terminal } from '@xterm/xterm';
import { ImageAddon } from '@xterm/addon-image';

export function attachTerminalImages(term: Terminal, isMobile: boolean) {
  const images = new ImageAddon({
    sixelSupport: true,
    iipSupport: true,
    kittySupport: true,
    showPlaceholder: false,
    storageLimit: isMobile ? 16 : 32,
    pixelLimit: ((isMobile ? 16 : 32) * 1_000_000) / 4,
    sixelSizeLimit: 8 * 1024 * 1024,
    iipSizeLimit: 8 * 1024 * 1024,
    kittySizeLimit: 8 * 1024 * 1024,
  });
  term.loadAddon(images);
  let disposed = false;
  let repaintQueued = false;
  const repaint = images.onImageAdded(() => {
    if (repaintQueued || disposed) return;
    repaintQueued = true;
    queueMicrotask(() => {
      repaintQueued = false;
      if (disposed || term.rows < 1) return;
      term.refresh(0, term.rows - 1);
    });
  });
  // Orca's patched handler acquires a decoder synchronously on the first SIXEL.
  const ready = Promise.resolve();
  return { images, ready, dispose: () => { disposed = true; repaint.dispose(); images.dispose(); } };
}
