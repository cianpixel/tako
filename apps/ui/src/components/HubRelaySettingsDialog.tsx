import React, { useEffect, useRef, useState } from 'react';
import { X, Loader2 } from 'lucide-react';
import {
  DEFAULT_RELAY_SETTINGS,
  normalizeRelaySettings,
  type RelaySettings,
} from '../p2p/relaySettings';

export function HubRelaySettingsDialog({
  settings,
  onSave,
  onClose,
}: {
  settings?: RelaySettings;
  onSave: (settings: RelaySettings) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => normalizeRelaySettings(settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>('[role="switch"]')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) closeRef.current();
      }
      if (event.key === 'Tab') {
        const items = Array.from(
          ref.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),select:not(:disabled),summary',
          ) || [],
        ).filter((el) => el.getClientRects().length);
        const first = items[0],
          last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      previous?.focus();
    };
  }, []);
  const change = <K extends keyof RelaySettings>(key: K, value: RelaySettings[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  const field =
    'w-24 rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-2.5 py-2 text-xs text-white disabled:opacity-40';
  const disabled = busy || !draft.enabled;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="hub-relay-settings-title"
        className="flex max-h-[calc(100dvh-32px)] w-full max-w-lg flex-col rounded-2xl border border-white/[0.12] bg-[#141414] text-[#e5e5e5] shadow-2xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/[0.08] p-5">
          <div>
            <h2 id="hub-relay-settings-title" className="text-sm font-semibold text-white">
              Hub relay settings
            </h2>
            <p className="mt-1 text-xs text-[#9a9a9a]">
              Administrator settings for every PC and phone on this Hub.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close relay settings"
            disabled={busy}
            onClick={onClose}
            className="rounded p-1 text-[#a3a3a3] hover:text-white disabled:opacity-40"
          >
            <X className="size-4" />
          </button>
        </div>
        <form
          className="flex min-h-0 flex-col overflow-hidden"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busyRef.current) return;
            setBusy(true);
            setError('');
            try {
              await onSave(draft);
              onClose();
            } catch (error) {
              setError(error instanceof Error ? error.message : String(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="min-h-0 overflow-y-auto p-5 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-xs font-medium">Automatic Hub relay</div>
                <p className="mt-1 text-[11px] leading-relaxed text-[#9a9a9a]">
                  Use an encrypted connection through Hub when direct P2P is unavailable. Active
                  relay uses Cloudflare message and execution quotas.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Automatic Hub relay"
                aria-checked={draft.enabled}
                disabled={busy}
                onClick={() => change('enabled', !draft.enabled)}
                className={`mt-0.5 h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors ${draft.enabled ? 'bg-emerald-500' : 'bg-[#444]'} disabled:opacity-40`}
              >
                <span
                  className={`block size-4 rounded-full bg-white transition-transform ${draft.enabled ? 'translate-x-4' : 'translate-x-0'}`}
                />
              </button>
            </div>
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-xs font-medium">Wait for direct P2P</span>
                <span className="mt-1 block text-[11px] text-[#9a9a9a]">
                  Seconds before switching to relay (1–30). Direct failures can switch sooner.
                </span>
              </span>
              <span className="flex items-center gap-2">
                <input
                  aria-label="P2P wait seconds"
                  type="number"
                  min={1}
                  max={30}
                  step={1}
                  required
                  disabled={disabled}
                  value={draft.p2p_timeout_ms / 1000}
                  onChange={(e) => change('p2p_timeout_ms', Number(e.target.value) * 1000)}
                  className={field}
                />
                <span className="text-xs text-[#9a9a9a]">s</span>
              </span>
            </label>
            <label className="block">
              <span className="block text-xs font-medium">Batch relay output</span>
              <p className="mt-1 text-[11px] leading-relaxed text-[#9a9a9a]">
                Input responsiveness and bulk loading speed are different. Batching adds a short
                wait, but packs more data into each message and can load terminal history and files
                faster. It also reduces Cloudflare message usage.
              </p>
              <select
                aria-label="Output batching"
                disabled={disabled}
                value={draft.batch_ms}
                onChange={(e) => change('batch_ms', Number(e.target.value))}
                className={`${field} mt-2 w-full`}
              >
                {[0, 10, 20, 50, 100].map((ms) => (
                  <option key={ms} value={ms}>
                    {ms === 0
                      ? 'Off — separate writes, not necessarily faster'
                      : `${ms} ms${ms === 20 ? ' — balanced default' : ms === 10 ? ' — shorter batching delay' : ' — longer wait, fewer messages'}`}
                  </option>
                ))}
              </select>
              <p className="mt-2 text-[11px] leading-relaxed text-[#a3a3a3]">
                Start with 20 ms. Off removes the batching wait, but small packets can fill the
                delivery window sooner and make loading slower. Small terminal input bypasses the
                batching wait at every setting, while preserving write order.
              </p>
              {draft.batch_ms === 0 && (
                <p role="status" className="mt-2 text-[11px] leading-relaxed text-amber-300">
                  Batching is off. Confirmations are sent early when half the delivery window is
                  received; sparse traffic is acknowledged within 100 ms. Network round trips and
                  per-message overhead still apply, so Off is not guaranteed to load faster.
                </p>
              )}
            </label>
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-xs font-medium">Queue limit per endpoint</span>
                <span className="mt-1 block text-[11px] leading-relaxed text-[#9a9a9a]">
                  1–16 MiB per connection, shared by terminal tabs and file transfers. Higher limits
                  use more memory during congestion; increasing this limit alone does not increase
                  transfer speed.
                </span>
              </span>
              <span className="flex items-center gap-2">
                <input
                  aria-label="Queue limit MiB"
                  type="number"
                  min={1}
                  max={16}
                  step={1}
                  required
                  disabled={disabled}
                  value={draft.queue_limit_mib}
                  onChange={(e) => change('queue_limit_mib', Number(e.target.value))}
                  className={field}
                />
                <span className="text-xs text-[#9a9a9a]">MiB</span>
              </span>
            </label>
            <details className="text-xs">
              <summary className="cursor-pointer text-[#a3a3a3]">Delivery flow control</summary>
              <label className="mt-3 flex items-center justify-between gap-4">
                <span>
                  Maximum unacknowledged packets{' '}
                  <span className="block mt-1 text-[11px] text-[#9a9a9a]">
                    1–32; default 8. Try 16 if bulk loading pauses while waiting for confirmations.
                    A larger window allows more data in flight, but is not a guaranteed speed
                    increase.
                  </span>
                </span>
                <input
                  aria-label="Maximum unacknowledged packets"
                  type="number"
                  min={1}
                  max={32}
                  step={1}
                  required
                  disabled={disabled}
                  value={draft.max_inflight}
                  onChange={(e) => change('max_inflight', Number(e.target.value))}
                  className={field}
                />
              </label>
            </details>
            <div className="rounded-lg bg-white/[0.04] p-3 text-[11px] leading-relaxed text-[#a3a3a3]">
              Changes apply to new connections. Existing sessions keep their settings until
              reconnecting. Disabling relay blocks new relay connections.
              <br />
              An exhausted queue or stalled delivery closes the connection and triggers recovery;
              restoration uses terminal history still retained on the PC.
            </div>
          </div>
          <div className="shrink-0 border-t border-white/[0.08] px-5 py-4">
            {error && (
              <p role="alert" className="mb-3 text-xs text-red-400">
                {error}
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => setDraft({ ...DEFAULT_RELAY_SETTINGS })}
                className="text-xs text-[#a3a3a3] hover:text-white disabled:opacity-40"
              >
                Restore defaults
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="rounded-lg border border-white/[0.12] px-3 py-2 text-xs disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex items-center gap-2 rounded-lg bg-[#f0f0f0] px-3 py-2 text-xs font-semibold text-[#141414] disabled:opacity-40"
                >
                  {busy && <Loader2 className="size-3 animate-spin" />}Save settings
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
