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
    const recover = () => {
      if (serviceWorker.controller) { clearAttempt(); return; }
      if (registration.active?.state !== 'activated') return;
      try {
        // Never loop when browser policy prevents control or storage is unavailable.
        if (sessionStorage.getItem(RECOVERY_KEY)) return;
        sessionStorage.setItem(RECOVERY_KEY, '1');
        window.location.reload();
      } catch { /* Storage can be blocked. */ }
    };
    // First installs may finish after register() resolves. Recover on activation
    // too, when clients.claim() did not give this particular tab a controller.
    const installing = registration.installing || registration.waiting;
    if (installing) {
      const onStateChange = () => {
        if (installing.state === 'activated' || installing.state === 'redundant') {
          installing.removeEventListener('statechange', onStateChange);
          recover();
        }
      };
      installing.addEventListener('statechange', onStateChange);
    }
    recover();
  } catch { /* The connection UI reports unavailable workers. */ }
}
