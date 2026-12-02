import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ClipboardPaste,
  Copy,
  KeyRound,
  Loader2,
  Monitor,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { api } from '../api/client';
import { useTranslation } from '../i18n';
import { TakoLogo } from './TakoLogo';

function detectDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Remote Browser';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android Phone';

  let os = '';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return os ? `${os} · ${browser}` : `Remote ${browser}`;
}

function detectConnectionBadge(): {
  kind: 'tailscale' | 'lan' | 'local';
  label: string;
  hostDisplay: string;
} {
  if (typeof window === 'undefined') {
    return { kind: 'local', label: 'Local', hostDisplay: 'localhost' };
  }
  const h = window.location.hostname.toLowerCase();
  const hostDisplay = window.location.host || h;

  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === 'wails.localhost') {
    return { kind: 'local', label: 'Localhost', hostDisplay };
  }
  if (h.endsWith('.ts.net') || h.startsWith('fd7a:115c:a1e0:')) {
    return { kind: 'tailscale', label: 'Tailscale', hostDisplay };
  }
  const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 100 && b >= 64 && b <= 127) {
      return { kind: 'tailscale', label: 'Tailscale', hostDisplay };
    }
  }
  return { kind: 'lan', label: 'LAN', hostDisplay };
}

export interface PairingScreenProps {
  onPaired: () => Promise<void> | void;
}

export const PairingScreen: React.FC<PairingScreenProps> = ({ onPaired }) => {
  const { t } = useTranslation();

  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [deviceName, setDeviceName] = useState<string>(detectDefaultDeviceName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shakeNonce, setShakeNonce] = useState(0);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const lastAutoSubmittedRef = useRef<string>('');

  const isMobileUA = useMemo(
    () => typeof navigator !== 'undefined' && /iPhone|iPad|Android/i.test(navigator.userAgent),
    [],
  );
  const conn = useMemo(detectConnectionBadge, []);
  const canReadClipboard =
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    Boolean(navigator.clipboard?.readText);

  const code = digits.join('');
  const isComplete = code.length === 6 && /^\d{6}$/.test(code);

  // Focus first empty digit on initial mount
  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      inputRefs.current[0]?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, []);

  const submitCode = useCallback(
    async (fullCode: string) => {
      if (busy || fullCode.length !== 6) return;
      setBusy(true);
      setError(null);
      try {
        await api.completePairing(fullCode, deviceName.trim() || 'Remote Device');
        await onPaired();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : t('app.pairFailed', 'Pairing failed');
        setError(msg);
        setShakeNonce((n) => n + 1);
        // Select the last box so user can immediately Backspace or paste a fresh code
        window.requestAnimationFrame(() => {
          inputRefs.current[5]?.focus();
          inputRefs.current[5]?.select();
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, deviceName, onPaired, t],
  );

  // Auto-submit once all 6 digits are entered cleanly
  useEffect(() => {
    if (isComplete && code !== lastAutoSubmittedRef.current) {
      lastAutoSubmittedRef.current = code;
      void submitCode(code);
    } else if (!isComplete) {
      lastAutoSubmittedRef.current = '';
    }
  }, [code, isComplete, submitCode]);

  const applyPastedString = (raw: string, startIndex = 0) => {
    const extracted = raw.replace(/\D/g, '').slice(0, 6);
    if (!extracted) return;
    setError(null);
    const next = [...digits];
    let cursor = startIndex;
    if (extracted.length === 6) {
      cursor = 0;
    }
    for (let i = 0; i < extracted.length && cursor < 6; i++, cursor++) {
      next[cursor] = extracted[i];
    }
    setDigits(next);
    const focusIdx = Math.min(5, cursor);
    window.requestAnimationFrame(() => {
      inputRefs.current[focusIdx]?.focus();
    });
  };

  const handleCellChange = (index: number, rawVal: string) => {
    setError(null);
    const clean = rawVal.replace(/\D/g, '');
    if (!clean) {
      const next = [...digits];
      next[index] = '';
      setDigits(next);
      return;
    }
    if (clean.length > 1) {
      applyPastedString(clean, index);
      return;
    }
    const next = [...digits];
    next[index] = clean;
    setDigits(next);
    if (index < 5) {
      inputRefs.current[index + 1]?.focus();
      inputRefs.current[index + 1]?.select();
    }
  };

  const handleCellKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (digits[index]) {
        e.preventDefault();
        const next = [...digits];
        next[index] = '';
        setDigits(next);
        setError(null);
      } else if (index > 0) {
        e.preventDefault();
        const next = [...digits];
        next[index - 1] = '';
        setDigits(next);
        setError(null);
        inputRefs.current[index - 1]?.focus();
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      inputRefs.current[index - 1]?.focus();
      inputRefs.current[index - 1]?.select();
    } else if (e.key === 'ArrowRight' && index < 5) {
      e.preventDefault();
      inputRefs.current[index + 1]?.focus();
      inputRefs.current[index + 1]?.select();
    }
  };

  const handleClear = () => {
    setDigits(['', '', '', '', '', '']);
    setError(null);
    lastAutoSubmittedRef.current = '';
    inputRefs.current[0]?.focus();
  };

  const handlePasteClick = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) applyPastedString(text, 0);
    } catch {
      inputRefs.current[0]?.focus();
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isComplete || busy) return;
    void submitCode(code);
  };

  return (
    <div className="relative h-full w-full flex items-center justify-center bg-[#0a0a0a] px-4 py-6 overflow-y-auto select-none">
      <style>{`
        @keyframes tako-pair-shake {
          0%, 100% { transform: translateX(0); }
          20% { transform: translateX(-6px); }
          40% { transform: translateX(6px); }
          60% { transform: translateX(-4px); }
          80% { transform: translateX(4px); }
        }
        .tako-pair-shake {
          animation: tako-pair-shake 320ms cubic-bezier(0.36, 0.07, 0.19, 0.97);
        }
      `}</style>

      {/* Subtle ambient glow behind card */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 flex items-center justify-center overflow-hidden"
      >
        <div className="h-[340px] w-[340px] rounded-full bg-[#ff5a1f]/[0.055] blur-[96px]" />
      </div>

      <div className="relative w-full max-w-[408px] rounded-2xl tako-dialog p-6 sm:p-7 space-y-5">
        {/* Header & live daemon badge */}
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="relative flex items-center justify-center h-14 w-14 rounded-2xl bg-gradient-to-b from-white/[0.07] to-white/[0.02] border border-white/[0.09] shadow-inner">
            <TakoLogo className="w-8 h-8" />
          </div>

          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-[11px] text-[#b8b8b8]">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]" />
            {conn.kind === 'tailscale' ? (
              <ShieldCheck className="w-3 h-3 text-emerald-300 shrink-0" />
            ) : conn.kind === 'lan' ? (
              <Wifi className="w-3 h-3 text-sky-300 shrink-0" />
            ) : (
              <Monitor className="w-3 h-3 text-[#a3a3a3] shrink-0" />
            )}
            <span className="font-medium text-[#e5e5e5]">{conn.label}</span>
            <span className="text-[#525252]">·</span>
            <span className="font-mono text-[10.5px] text-[#8f8f8f] truncate max-w-[190px]">
              {conn.hostDisplay}
            </span>
          </div>

          <div className="space-y-1 pt-0.5">
            <h1 className="text-[17px] font-semibold tracking-tight text-[#f5f5f5]">
              {t('app.connectTitle', 'Connect to Tako Daemon')}
            </h1>
            <p className="text-[12px] leading-relaxed text-[#9e9e9e]">
              {conn.kind === 'local'
                ? t(
                    'app.connectSubtitleLocal',
                    'Enter the 6-digit pairing code from Remote, or run the command below on this machine.',
                  )
                : t(
                    'app.connectSubtitle',
                    'Enter the 6-digit pairing code shown in Tako Desktop → Remote on your computer.',
                  )}
            </p>
          </div>
        </div>

        <form onSubmit={handleFormSubmit} className="space-y-4">
          {/* 6-Digit OTP Input Grid */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[#c8c8c8]">
                <KeyRound className="w-3.5 h-3.5 text-[#8a8a8a]" />
                <span>{t('app.pairCodeLabel', '6-Digit Pairing Code')}</span>
              </label>

              <div className="flex items-center gap-2">
                {code.length > 0 && !busy && (
                  <button
                    type="button"
                    onClick={handleClear}
                    className="text-[11px] text-[#8a8a8a] hover:text-[#e5e5e5] transition-colors cursor-pointer"
                  >
                    {t('app.clearCode', 'Clear')}
                  </button>
                )}
                {canReadClipboard && !busy && (
                  <button
                    type="button"
                    onClick={() => void handlePasteClick()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.07] text-[11px] text-[#d4d4d4] transition-colors cursor-pointer active:scale-[0.97]"
                  >
                    <ClipboardPaste className="w-3 h-3" />
                    <span>{t('app.pasteCode', 'Paste')}</span>
                  </button>
                )}
              </div>
            </div>

            <div
              key={shakeNonce}
              className={`flex items-center justify-between gap-1.5 sm:gap-2 ${
                shakeNonce > 0 && error ? 'tako-pair-shake' : ''
              }`}
            >
              {digits.map((digit, idx) => (
                <React.Fragment key={idx}>
                  {idx === 3 && (
                    <span aria-hidden="true" className="text-[#525252] font-mono text-sm select-none">
                      –
                    </span>
                  )}
                  <input
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="numeric"
                    autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                    value={digit}
                    disabled={busy}
                    aria-label={`Digit ${idx + 1}`}
                    onFocus={(e) => e.currentTarget.select()}
                    onPaste={(e) => {
                      e.preventDefault();
                      applyPastedString(e.clipboardData.getData('text'), idx);
                    }}
                    onChange={(e) => handleCellChange(idx, e.target.value)}
                    onKeyDown={(e) => handleCellKeyDown(idx, e)}
                    className={`h-12 w-full min-w-0 text-center font-mono text-[19px] font-semibold rounded-xl border transition-all duration-150 focus:outline-none disabled:opacity-50 ${
                      error
                        ? 'bg-red-500/[0.06] border-red-500/40 text-[#f5f5f5] focus:border-red-400'
                        : digit
                          ? 'bg-[#1b1b1e] border-white/[0.22] text-[#ffffff] focus:border-white/[0.4] focus:shadow-[0_0_0_3px_rgba(255,255,255,0.06)]'
                          : 'bg-[#121214] border-white/[0.09] text-[#f5f5f5] focus:bg-[#17171a] focus:border-white/[0.32] focus:shadow-[0_0_0_3px_rgba(255,255,255,0.05)]'
                    }`}
                  />
                </React.Fragment>
              ))}
            </div>
          </div>

          {/* Device Name Field */}
          <div className="space-y-1.5">
            <label className="block text-[11.5px] font-medium text-[#c8c8c8]">
              {t('app.deviceNameLabel', 'This Device Name')}
            </label>
            <div className="relative flex items-center">
              {isMobileUA ? (
                <Smartphone className="w-3.5 h-3.5 text-[#7a7a7a] absolute left-3 pointer-events-none" />
              ) : (
                <Monitor className="w-3.5 h-3.5 text-[#7a7a7a] absolute left-3 pointer-events-none" />
              )}
              <input
                type="text"
                value={deviceName}
                disabled={busy}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="My Device"
                className="w-full h-9 pl-9 pr-3 text-[12.5px] rounded-xl bg-[#121214] border border-white/[0.09] text-[#ededed] placeholder:text-[#5c5c5c] focus:outline-none focus:bg-[#17171a] focus:border-white/[0.28] transition-colors select-text"
              />
            </div>
          </div>

          {/* Inline Error */}
          {error && (
            <div className="flex items-start gap-2 text-[11.5px] text-red-200 bg-red-500/10 border border-red-500/25 rounded-xl px-3 py-2.5">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span className="leading-snug">{error}</span>
            </div>
          )}

          {/* Primary Action Button */}
          <button
            type="submit"
            disabled={busy || !isComplete}
            className={`w-full h-10 rounded-xl text-[12.5px] font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 ${
              busy || !isComplete
                ? 'bg-white/[0.08] text-[#737373] border border-white/[0.06] cursor-not-allowed'
                : 'bg-[#f5f5f5] hover:bg-white text-[#0a0a0a] shadow-[0_1px_12px_rgba(255,255,255,0.12)] cursor-pointer active:scale-[0.985]'
            }`}
          >
            {busy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{t('app.pairingBtn', 'Verifying…')}</span>
              </>
            ) : (
              <>
                <span>{t('app.pairAndOpenBtn', 'Pair & Open Workspace')}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </form>

        {/* Contextual Footer Hint */}
        {conn.kind === 'local' ? (
          <div className="pt-3.5 border-t border-white/[0.07] space-y-2">
            <div className="text-[11px] text-center text-[#7a7a7a]">
              {t('app.onHostHint', 'Opening directly on the daemon machine?')}
            </div>
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#121214] border border-white/[0.08]">
              <code className="font-mono text-xs text-[#e5e5e5] select-all">tako ui</code>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText('tako ui');
                  setCopiedCmd(true);
                  window.setTimeout(() => setCopiedCmd(false), 1500);
                }}
                title="Copy command"
                className="p-1 rounded-md text-[#8a8a8a] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                {copiedCmd ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="pt-3 border-t border-white/[0.07] text-center">
            <p className="text-[11px] leading-relaxed text-[#7c7c7c]">
              {t(
                'app.remoteHowTo',
                'On your computer: open the right sidebar → Remote → click Generate 6-Digit Pairing Code (valid for 2 min).',
              )}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
