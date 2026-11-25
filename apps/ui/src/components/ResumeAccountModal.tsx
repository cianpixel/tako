import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, TerminalInfo } from '../api/client';
import { OpenAIIcon } from './ProviderIcons';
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
      if (canNativeResume) {
        const trm = await api.resumeSession(sessionId, {
          account_id: selectedAccountId,
          cwd: cwd || undefined,
        });
        onResumed(trm);
      } else if (canHandoff) {
        const res = await api.handoffSession(sessionId, {
          target_account_id: selectedAccountId,
          cwd: cwd || undefined,
        });
        onResumed(res.terminal);
      }
      onClose();
    } catch (e: any) {
      setSubmitErr(e.message || 'Thao tác thất bại');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-white/[0.08] bg-[#141416] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07] bg-[#101012]">
          <div>
            <h2 className="text-sm font-semibold text-[#f0f0f0]">Resume Session — Chọn Account</h2>
            {data && (
              <p className="text-xs text-[#8a8a90] mt-0.5 truncate max-w-md">
                {data.session.title} ·{' '}
                <span className="font-mono text-[#737373]">{data.session.native_session_id.slice(0, 12)}</span>
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {isLoading && (
            <div className="text-xs text-[#8a8a90] py-6 text-center">Đang kiểm tra tương thích account...</div>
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
                    <strong>Lưu ý lệch Account:</strong> Phiên này lần cuối chạy bằng <strong>Acc cuối</strong> khác với{' '}
                    <strong>Account mặc định của Project</strong>. Chọn đúng <strong>Acc cuối</strong> để Native Resume nguyên bản.
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-medium text-[#c4c4c4]">Chọn account để tiếp tục phiên:</label>
                {data.candidates.map((cand) => {
                  const isSelected = cand.account.id === selectedAccountId;
                  return (
                    <button
                      key={cand.account.id}
                      type="button"
                      onClick={() => setSelectedAccountId(cand.account.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
                        isSelected
                          ? 'border-white/[0.22] bg-[#222226]'
                          : 'border-white/[0.07] bg-[#0e0e10] hover:border-white/[0.14]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                              isSelected ? 'border-[#f0f0f0]' : 'border-[#636369]'
                            }`}
                          >
                            {isSelected && <span className="w-2 h-2 rounded-full bg-[#f0f0f0]" />}
                          </span>
                          <OpenAIIcon className="w-3.5 h-3.5 text-[#e4e4e7]" />
                          <span className="text-xs font-semibold text-[#f0f0f0]">{cand.account.display_name}</span>
                          {cand.account.identity_label && (
                            <span className="text-xs text-[#737373]">({cand.account.identity_label})</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {cand.is_last_used && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-white/[0.07] text-[#e5e5e5] border border-white/[0.08]">
                              Last used
                            </span>
                          )}
                          {cand.is_workspace_default && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-white/[0.05] text-[#b8b8b8] border border-white/[0.07]">
                              Project default
                            </span>
                          )}
                          {cand.mode === 'native_resume' ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                              Native Resume
                            </span>
                          ) : cand.mode === 'handoff_only' ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
                              Context Handoff
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-white/[0.04] text-[#8a8a90] border border-white/[0.06]">
                              {cand.mode === 'account_action_required' ? 'Cần đăng nhập lại' : 'Khác CODEX_HOME'}
                            </span>
                          )}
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

              <div>
                <label className="block text-xs font-medium text-[#9e9e9e] mb-1">Working Directory (CWD)</label>
                <input
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5] focus:outline-none focus:border-white/[0.22]"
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

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/[0.07] bg-[#101012]">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-lg border border-white/[0.08] text-[#c4c4c4] hover:bg-white/[0.05] cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={!canSubmit || submitting}
            className="px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-40 disabled:cursor-not-allowed bg-[#f0f0f0] hover:bg-white text-[#141414] flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            {submitting
              ? 'Đang mở terminal...'
              : canNativeResume
                ? `Resume với ${selectedCand?.account.display_name}`
                : canHandoff
                  ? `Handoff sang ${selectedCand?.account.display_name}`
                  : 'Không khả dụng'}
          </button>
        </div>
      </div>
    </div>
  );
};
