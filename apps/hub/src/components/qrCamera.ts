/** Device IDs are opaque on the web; Android's native ID is matched only to its label. */
export function preferredQRCamera(cameras: MediaDeviceInfo[], nativeId = '') {
  if (nativeId) {
    const native = cameras.find((camera) => {
      const match = camera.label.match(/\bcamera2?\s+(.+?),?\s*,?\s*facing\s+back\b/i);
      return match?.[1].replace(/,$/, '').trim() === nativeId;
    });
    if (native) return native;
  }
  const rear = cameras.filter((camera) => /back|rear|environment|后置|後置/i.test(camera.label));
  const ordinary = rear.filter((camera) => !/ultra|telephoto|macro|depth|0[.,]5|0[.,]6/i.test(camera.label));
  return ordinary.find((camera) => /\bmain\b|\bprimary\b|\b1x\b/i.test(camera.label)) || ordinary[0] || rear[0];
}

export function nativePrimaryCamera() {
  if (!/\bTakoCamera\/1\b/.test(navigator.userAgent)) return '';
  try { return window.prompt('tako:primary-camera', '') || ''; } catch { return ''; }
}
