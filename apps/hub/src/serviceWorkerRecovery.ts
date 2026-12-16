const RECOVERY_KEY = 'tako_sw_reload_attempted';

/** A browser hard reload can intentionally bypass an otherwise active worker. */
export async function registerHubWorker(): Promise<void> {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  const serviceWorker = navigator.serviceWorker;
  const clearAttempt = () => {
    if (!serviceWorker.controller) return;
    try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* Storage can be blocked. */ }
  };
  serviceWorker.addEventListener('controllerchange', clearAttempt);
  try {
    const registration = await serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    if (serviceWorker.controller) { clearAttempt(); return; }
    // Only reload when a worker is already active. First installs can claim the page normally.
    if (registration.active?.state !== 'activated') return;
    // Never loop when browser policy prevents control or storage is unavailable.
    if (sessionStorage.getItem(RECOVERY_KEY)) return;
    sessionStorage.setItem(RECOVERY_KEY, '1');
    window.location.reload();
  } catch { /* The connection UI reports unavailable workers. */ }
}
