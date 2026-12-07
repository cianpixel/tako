import React, { useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { HubPortalDialog } from './HubPortalDialog';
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
  const busyRef = useRef(false);
  const change = <K extends keyof RelaySettings>(key: K, value: RelaySettings[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));
  const field =
    'w-24 rounded-lg border border-white/[0.12] bg-[#0d0d0d] px-2.5 py-2 text-xs text-white disabled:opacity-40';
  const disabled = busy || !draft.enabled;
  return (
    <HubPortalDialog
      title="Hub relay settings"
      description="Administrator settings for every PC and phone on this Hub."
      busy={busy}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setError('');
        try {
          await onSave(draft);
          onClose();
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error));
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      }}
      footer={
        <>
          <button type="button" className="hub-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="hub-button hub-primary" disabled={busy}>
            {busy && <Loader2 size={14} className="animate-spin" />}Save settings
          </button>
        </>
      }
    >
      {error && (
        <p role="alert" className="hub-form-notice is-error">
          {error}
        </p>
      )}
      <div className="hub-relay-fields">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-xs font-medium">Automatic Hub relay</div>
            <p className="mt-1 text-[11px] leading-relaxed text-[#9a9a9a]">
              Use an encrypted connection through Hub when direct P2P is unavailable. Active relay
              uses Cloudflare message and execution quotas.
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
            Input responsiveness and bulk loading speed are different. Batching adds a short wait,
            but packs more data into each message and can load terminal history and files faster. It
            also reduces Cloudflare message usage.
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
            Off removes the batching timer. More small packets mean more message overhead; updated
            endpoints use a byte budget so tiny packets no longer exhaust an 8-packet window. Small
            RPC requests and live terminal input/output bypass the batching timer. Existing write
            order is preserved.
          </p>
          {draft.batch_ms === 0 && (
            <p role="status" className="mt-2 text-[11px] leading-relaxed text-amber-300">
              Batching is off. Data is sent without a batching timer. Confirmations are sent during
              bursts; sparse traffic is acknowledged within 16 ms by updated endpoints. Network
              round trips and per-message overhead still apply, so Off is not guaranteed to load
              faster.
            </p>
          )}
        </label>
        <label className="flex items-start justify-between gap-4">
          <span>
            <span className="block text-xs font-medium">Queue limit per endpoint</span>
            <span className="mt-1 block text-[11px] leading-relaxed text-[#9a9a9a]">
              1–16 MiB per connection, shared by terminal tabs and file transfers. Higher limits use
              more memory during congestion; increasing this limit alone does not increase transfer
              speed.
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
              Send window (64 KiB units){' '}
              <span className="block mt-1 text-[11px] text-[#9a9a9a]">
                1-32 units; default 8 = 512 KiB in flight, capped by the queue limit. Small messages
                share this byte budget. Update the PC app too: older endpoints still interpret this
                value as a packet count.
              </span>
            </span>
            <input
              aria-label="Send window (64 KiB units)"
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
        <button
          type="button"
          className="hub-relay-reset"
          disabled={busy}
          onClick={() => setDraft({ ...DEFAULT_RELAY_SETTINGS })}
        >
          Restore defaults
        </button>
      </div>
    </HubPortalDialog>
  );
}
