import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, TerminalInfo } from '../api/client';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';
import { loadSettings } from '../utils/settings';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, X } from 'lucide-react';

interface ResumeAccountModalProps {
  sessionId: string | null;
  workspaceProjectId?: string;
  onClose: () => void;
  onResumed: (term: TerminalInfo) => void;
}

export const ResumeAccountModal: React.FC<ResumeAccountModalProps> = ({
  sessionId,
  workspaceProjectId,
  onClose,
  onResumed,
}) => {
  const { t } = useTranslation();
  const { data, isLoading, error } = useQuery({
    queryKey: ['resume-options', sessionId, workspaceProjectId],
    queryFn: () => api.getResumeOptions(sessionId!, workspaceProjectId),
    enabled: !!sessionId,
  });

  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [cwd, setCwd] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setCwd(data.session.cwd || '');
    const rec =
      data.candidates.find(
        (c) => c.is_last_used && (c.mode === 'native_resume' || c.mode === 'handoff_only'),
      ) ??
      data.candidates.find((c) => c.recommended) ??
      data.candidates.find((c) => c.is_last_used) ??
      data.candidates[0];
    setSelectedAccountId(rec?.account.id ?? '');
    setSubmitErr(null);
  }, [data]);

  if (!sessionId) return null;

  const selectedCand = data?.candidates.find((c) => c.account.id === selectedAccountId);
  const canNativeResume = selectedCand?.mode === 'native_resume';
  const canHandoff = selectedCand?.mode === 'handoff_only';
  const canSubmit = canNativeResume || canHandoff;

  const handleConfirm = async () => {
    if (!canSubmit || !selectedAccountId) return;
    setSubmitting(true);
    setSubmitErr(null);
    try {
      const { agentPermissionMode, agentConfigs } = loadSettings();
      const agent_settings = { agentPermissionMode, agentConfigs };
      if (canNativeResume) {
        const trm = await api.resumeSession(sessionId, {
          account_id: selectedAccountId,
          cwd: cwd || undefined,
          agent_settings,
        });
        onResumed(trm);
      } else if (canHandoff) {
        const res = await api.handoffSession(sessionId, {
          target_account_id: selectedAccountId,
          cwd: cwd || undefined,
          agent_settings,
        });
        onResumed(res.terminal);
      }
      onClose();
    } catch (e: any) {
      setSubmitErr(e.message || t('resume.actionFailed', 'Failed to resume session'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-[12px] tako-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-[#f0f0f0]">
              {t('resume.modalTitle', 'Resume Session — Select Account')}
            </h2>
            {data && (
              <p className="text-xs text-[#acacac] mt-0.5 truncate max-w-md">
                {data.session.title} ·{' '}
                <span className="font-mono text-[#737373]">{data.session.native_session_id.slice(0, 12)}</span>
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {isLoading && (
            <div className="text-xs text-[#acacac] py-6 text-center">
              {t('resume.checkingCompatibility', 'Checking account compatibility...')}
            </div>
          )}
          {error && (
            <div className="text-xs text-red-400 bg-red-950/50 border border-red-900 rounded-lg p-3">
              {(error as Error).message}
            </div>
          )}

          {data && (
            <>
              {data.mismatch_warning && (
                <div className="flex items-start gap-2.5 rounded-lg bg-amber-950/30 border border-amber-800/50 p-3 text-xs text-amber-200/90">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong>{t('resume.mismatchTitle', 'Account mismatch notice:')}</strong>{' '}
                    {t(
                      'resume.mismatchBody',
                      'This session was last run with an account different from the Project default. Select the "Last used" account for full Native Resume.',
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-medium text-[#c4c4c4]">
                  {t('resume.selectAccountLabel', 'Select an account to continue this session:')}
                </label>
                {data.candidates.map((cand) => {
                  const isSelected = cand.account.id === selectedAccountId;
                  return (
                    <button
                      key={cand.account.id}
                      type="button"
                      onClick={() => setSelectedAccountId(cand.account.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
                        isSelected
                          ? 'border-white/[0.22] bg-[#262626]'
                          : 'border-white/[0.07] bg-[#121212] hover:border-white/[0.14]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                              isSelected ? 'border-[#f0f0f0]' : 'border-[#737373]'
                            }`}
                          >
                            {isSelected && <span className="w-2 h-2 rounded-full bg-[#f0f0f0]" />}
                          </span>
                          {data.session.provider === 'antigravity' ? (
                            <AntigravityIcon className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <OpenAIIcon className="w-3.5 h-3.5 text-[#e5e5e5] shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-[#f0f0f0]">{cand.account.display_name}</span>
                          {(() => {
                            const raw = (cand.account.identity_label || '').trim();
                            if (!raw) return null;
                            const name = (cand.account.display_name || '').trim();
                            let suffix = raw;
                            if (name && raw.toLowerCase().startsWith(name.toLowerCase())) {
                              suffix = raw
                                .slice(name.length)
                                .replace(/^[\s·•\-—/]+/, '')
                                .trim();
                            }
                            if (!suffix) return null;
                            return <span className="text-xs text-[#737373]">({suffix})</span>;
                          })()}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {cand.is_last_used && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-white/[0.07] text-[#e5e5e5] border border-white/[0.08]">
                              {t('resume.lastUsedBadge', 'Last used')}
                            </span>
                          )}
                          {cand.is_workspace_default && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-white/[0.05] text-[#b8b8b8] border border-white/[0.07]">
                              {t('resume.projectDefaultBadge', 'Project default')}
                            </span>
                          )}
                          {cand.mode === 'handoff_only' ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
                              Context Handoff
                            </span>
                          ) : cand.mode !== 'native_resume' ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-white/[0.04] text-[#acacac] border border-white/[0.06]">
                              {cand.mode === 'account_action_required'
                                ? t('resume.reloginRequiredBadge', 'Sign-in required')
                                : t('resume.differentHomeBadge', 'Different CODEX_HOME')}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="mt-1.5 pl-5.5 flex items-start gap-1.5 text-xs">
                        {cand.mode === 'native_resume' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        )}
                        <span className="text-[#9e9e9e]">{cand.reason}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {data.session.provider === 'antigravity' && selectedCand && !selectedCand.is_last_used && (
                <div className="flex items-start gap-2.5 rounded-lg bg-amber-950/30 border border-amber-800/45 p-2.5 text-[11.5px] text-amber-200/90 leading-relaxed">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    {t(
                      'resume.agyGlobalSwitchNotice',
                      'Switching Antigravity account updates the global active agy login for new sessions. Already-running agy tabs are not interrupted.',
                    )}
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#9e9e9e] mb-1">
                  {t('resume.cwdLabel', 'Working Directory (CWD)')}
                </label>
                <input
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-[#121212] border border-white/[0.08] text-[#e5e5e5] focus:outline-none focus:border-white/[0.22]"
                />
              </div>

              {submitErr && (
                <div className="text-xs text-red-300 bg-red-950/50 border border-red-900 rounded-lg p-2.5">
                  {submitErr}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/[0.07] bg-[#141414]">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-lg border border-white/[0.08] text-[#c4c4c4] hover:bg-white/[0.05] cursor-pointer"
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={!canSubmit || submitting}
            className="px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-40 disabled:cursor-not-allowed bg-[#f0f0f0] hover:bg-white text-[#141414] flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            {submitting
              ? t('resume.openingTerminal', 'Opening terminal...')
              : canNativeResume
                ? t('resume.resumeWithBtn', 'Resume with {{name}}', { name: selectedCand?.account.display_name ?? '' })
                : canHandoff
                  ? t('resume.handoffToBtn', 'Handoff to {{name}}', { name: selectedCand?.account.display_name ?? '' })
                  : t('resume.unavailableBtn', 'Unavailable')}
          </button>
        </div>
      </div>
    </div>
  );
};
