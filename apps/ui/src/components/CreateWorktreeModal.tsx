import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Worktree } from '../api/client';
import { GitBranch, Plus, X } from 'lucide-react';

interface CreateWorktreeModalProps {
  projectId: string | null;
  projectName?: string;
  onClose: () => void;
  onCreated: (wt: Worktree, launchCodex: boolean) => void;
}

export const CreateWorktreeModal: React.FC<CreateWorktreeModalProps> = ({
  projectId,
  projectName,
  onClose,
  onCreated,
}) => {
  const qc = useQueryClient();
  const branchesQ = useQuery({
    queryKey: ['branches', projectId],
    queryFn: () => api.listBranches(projectId!),
    enabled: !!projectId,
  });

  const [branch, setBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [launchCodex, setLaunchCodex] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!projectId) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branch.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const wt = await api.createWorktree(projectId, {
        branch: branch.trim(),
        base_branch: baseBranch || undefined,
      });
      qc.invalidateQueries({ queryKey: ['worktrees', projectId] });
      onCreated(wt, launchCodex);
      setBranch('');
      onClose();
    } catch (e: any) {
      setErr(e.message || 'Tạo worktree thất bại');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-violet-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Tạo Git Worktree mới — {projectName}</h2>
          </div>
          <button onClick={onClose} className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <p className="text-zinc-400 leading-relaxed">
            Mỗi Worktree là một thư mục độc lập của cùng Git repo, giúp chạy nhiều AI agent song song trên các nhánh khác nhau mà không xung đột file.
          </p>

          <div>
            <label className="block text-zinc-300 font-medium mb-1">Tên nhánh mới (hoặc nhánh có sẵn)</label>
            <input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="vd: feat/worktree-ui"
              autoFocus
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-zinc-300 font-medium mb-1">Nhánh gốc (Base branch)</label>
            <select
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200"
            >
              <option value="">(HEAD hiện tại)</option>
              {(branchesQ.data?.items ?? []).map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2 cursor-pointer text-zinc-300">
            <input
              type="checkbox"
              checked={launchCodex}
              onChange={(e) => setLaunchCodex(e.target.checked)}
              className="rounded border-zinc-700 accent-emerald-500"
            />
            Mở ngay Codex CLI trong worktree mới sau khi tạo
          </label>

          {err && <div className="p-2.5 rounded-lg bg-red-950/60 border border-red-900 text-red-300">{err}</div>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={busy || !branch.trim()}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {busy ? 'Đang tạo...' : 'Tạo Worktree'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
