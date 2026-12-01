// Paired phones can connect over HTTP, where the Clipboard API is unavailable.
export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* use the user-gesture fallback */ }
  }
  const active = document.activeElement as HTMLElement | null;
  const input = document.createElement('textarea'); input.value = text;
  input.setAttribute('aria-hidden', 'true'); input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(input);
  try { input.focus(); input.select(); if (!document.execCommand('copy')) throw new Error('Could not copy to the clipboard.'); }
  finally { input.remove(); active?.focus({ preventScroll: true }); }
}
