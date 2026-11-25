import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, TerminalInfo } from '../api/client';
import { AlertTriangle, CheckCircle2, Play, X, ShieldAlert } from 'lucide-react';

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
    const rec = data.candidates.find((c) => c.recommended) ?? data.candidates.find((c) => c.is_last_used) ?? data.candidates[0];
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Resume Codex Session — Chọn Account</h2>
            {data && (
              <p className="text-xs text-zinc-400 mt-0.5 truncate max-w-md">
                {data.session.title} · <span className="font-mono text-zinc-500">{data.session.native_session_id.slice(0, 12)}</span>
              </p>
            )}
          </div>
          <button onClick={onClose} className="p-1 text-zinc-400 hover:text-zinc-100 rounded cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {isLoading && <div className="text-xs text-zinc-400 py-6 text-center">Đang kiểm tra tương thích account...</div>}
          {error && <div className="text-xs text-red-400 bg-red-950/50 border border-red-900 rounded p-3">{(error as Error).message}</div>}

          {data && (
            <>
              {data.mismatch_warning && (
                <div className="flex items-start gap-2.5 rounded-lg bg-amber-950/50 border border-amber-800/70 p-3 text-xs text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong>Lưu ý lệch Account:</strong> Phiên này lần cuối chạy bằng <strong>Acc cuối</strong> khác với{' '}
                    <strong>Account mặc định của Workspace hiện tại</strong>. Chọn đúng <strong>Acc cuối</strong> để Native Resume nguyên bản.
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-medium text-zinc-300">Chọn account để tiếp tục phiên:</label>
                {data.candidates.map((cand) => {
                  const isSelected = cand.account.id === selectedAccountId;
                  return (
                    <button
                      key={cand.account.id}
                      type="button"
                      onClick={() => setSelectedAccountId(cand.account.id)}
                      className={`w-full text-left p-3 rounded-lg border transition-all cursor-pointer ${
                        isSelected
                          ? cand.mode === 'native_resume'
                            ? 'border-emerald-500/80 bg-emerald-950/25'
                            : 'border-amber-500/70 bg-amber-950/20'
                          : 'border-zinc-800 bg-zinc-950/50 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                              isSelected ? 'border-emerald-400' : 'border-zinc-600'
                            }`}
                          >
                            {isSelected && <span className="w-2 h-2 rounded-full bg-emerald-400" />}
                          </span>
                          <span className="text-sm font-medium text-zinc-100">{cand.account.display_name}</span>
                          {cand.account.identity_label && (
                            <span className="text-xs text-zinc-500">({cand.account.identity_label})</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {cand.is_last_used && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
                              Acc cuối (Last used)
                            </span>
                          )}
                          {cand.is_workspace_default && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-violet-500/20 text-violet-300 border border-violet-500/30">
                              Mặc định Workspace
                            </span>
                          )}
                          {cand.mode === 'native_resume' ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                              Native Resume
                            </span>
                          ) : cand.mode === 'handoff_only' ? (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                              Context Handoff (Phiên mới)
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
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
                        <span className={cand.mode === 'native_resume' ? 'text-emerald-300/90' : 'text-zinc-400'}>
                          {cand.reason}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1">Working Directory (CWD)</label>
                <input
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {submitErr && (
                <div className="text-xs text-red-300 bg-red-950/50 border border-red-900 rounded-lg p-2.5">{submitErr}</div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-zinc-800 bg-zinc-950/60">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
          >
            Hủy
          </button>
          <button
            onClick={handleConfirm}
            disabled={!canSubmit || submitting}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-lg disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center gap-1.5 cursor-pointer ${
              canHandoff ? 'bg-amber-600 hover:bg-amber-500' : 'bg-emerald-600 hover:bg-emerald-500'
            }`}
          >
            <Play className="w-3.5 h-3.5" />
            {submitting
              ? 'Đang mở terminal...'
              : canNativeResume
                ? `Native Resume với ${selectedCand?.account.display_name}`
                : canHandoff
                  ? `Context Handoff với ${selectedCand?.account.display_name} (Phiên mới)`
                  : 'Không khả dụng'}
          </button>
        </div>
      </div>
    </div>
  );
};
