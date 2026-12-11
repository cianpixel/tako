// The session stays in memory only long enough to set an HttpOnly cookie.
// Coalesce requests so a daemon restart does not trigger a burst of handshakes.
let pending: Promise<void> | undefined;

export function authenticateDesktop(): Promise<void> {
  if (!window.takoDesktop) return Promise.resolve();
  if (pending) return pending;
  pending = (async () => {
    const session = await window.takoDesktop!.DesktopSession();
    const response = await fetch('/auth/desktop', {
      method: 'POST', credentials: 'include', headers: { 'X-Tako-Desktop-Session': session },
    });
    if (!response.ok) throw new Error('Could not connect to Tako');
  })().finally(() => { pending = undefined; });
  return pending;
}
