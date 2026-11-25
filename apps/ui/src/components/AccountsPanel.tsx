import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, TerminalInfo } from '../api/client';
import { FolderInput, Plus, RefreshCw, Shield, Trash2 } from 'lucide-react';

interface AccountsPanelProps {
  onOpenTerminal: (term: TerminalInfo) => void;
}

export const AccountsPanel: React.FC<AccountsPanelProps> = ({ onOpenTerminal }) => {
  const qc = useQueryClient();
  const { data: accData } = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts });
  const { data: capData } = useQuery({ queryKey: ['capabilities'], queryFn: api.capabilities });

  const [newName, setNewName] = useState('');
  const [importName, setImportName] = useState('');
  const [importPath, setImportPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleAddCodex = async (deviceAuth: boolean) => {
    if (!newName.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await api.createCodexAccount(newName.trim(), deviceAuth);
      setNewName('');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      onOpenTerminal(res.terminal);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!importPath.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await api.importCodexHome(importName.trim() || 'Imported Codex', importPath.trim());
      setImportName('');
      setImportPath('');
      qc.invalidateQueries({ queryKey: ['accounts'] });
      qc.invalidateQueries({ queryKey: ['sessions'] });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = async (id: string) => {
    await api.checkAccount(id);
    qc.invalidateQueries({ queryKey: ['accounts'] });
  };

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Gỡ "${name}" khỏi Tako? (Thư mục CODEX_HOME gốc trên ổ đĩa KHÔNG bị xóa)`)) return;
    await api.deleteAccount(id);
    qc.invalidateQueries({ queryKey: ['accounts'] });
  };

  return (
    <div className="p-2.5 space-y-4 overflow-y-auto h-full text-xs">
      {err && <div className="p-2 rounded bg-red-950/60 border border-red-900 text-red-300">{err}</div>}

      <div className="space-y-2">
        <div className="font-semibold text-zinc-200 flex items-center justify-between">
          <span>Codex Accounts (CODEX_HOME)</span>
          <span className="text-[10px] text-zinc-500">{capData?.codex.version || ''}</span>
        </div>

        {accData?.items.map((acc) => (
          <div key={acc.id} className="p-2.5 rounded-lg border border-zinc-800 bg-zinc-900/70 space-y-1">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${acc.status === 'ready' ? 'bg-emerald-400' : 'bg-amber-400'}`}
                />
                <span className="font-medium text-zinc-100">{acc.display_name}</span>
                {acc.is_global_default && (
                  <span className="px-1 py-0.5 text-[9px] rounded bg-zinc-800 text-zinc-300">Default</span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button onClick={() => handleCheck(acc.id)} title="Kiểm tra login status" className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer">
                  <RefreshCw className="w-3 h-3" />
                </button>
                <button onClick={() => handleDelete(acc.id, acc.display_name)} title="Gỡ khỏi Tako" className="p-1 text-zinc-400 hover:text-red-400 cursor-pointer">
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div className="text-[10px] font-mono text-zinc-500 truncate" title={acc.home_path}>
              {acc.home_path}
            </div>
            <div className="text-[10px] text-zinc-400">{acc.status_reason || acc.status}</div>
          </div>
        ))}
      </div>

      <div className="p-2.5 rounded-lg border border-zinc-800 bg-zinc-950/60 space-y-2">
        <div className="font-medium text-zinc-300 flex items-center gap-1.5">
          <Plus className="w-3.5 h-3.5 text-emerald-400" /> Thêm Codex Account mới
        </div>
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Tên account (vd: Codex Work)"
          className="w-full px-2.5 py-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200"
        />
        <div className="flex gap-1.5">
          <button
            disabled={busy || !newName.trim()}
            onClick={() => handleAddCodex(false)}
            className="flex-1 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium cursor-pointer"
          >
            Login (Browser)
          </button>
          <button
            disabled={busy || !newName.trim()}
            onClick={() => handleAddCodex(true)}
            className="flex-1 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
          >
            Device Auth
          </button>
        </div>
      </div>

      <div className="p-2.5 rounded-lg border border-zinc-800 bg-zinc-950/60 space-y-2">
        <div className="font-medium text-zinc-300 flex items-center gap-1.5">
          <FolderInput className="w-3.5 h-3.5 text-sky-400" /> Import CODEX_HOME có sẵn
        </div>
        <input
          value={importName}
          onChange={(e) => setImportName(e.target.value)}
          placeholder="Tên hiển thị"
          className="w-full px-2.5 py-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200"
        />
        <input
          value={importPath}
          onChange={(e) => setImportPath(e.target.value)}
          placeholder="VD: C:\Users\Me\.codex-work"
          className="w-full px-2.5 py-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 font-mono text-[11px]"
        />
        <button
          disabled={busy || !importPath.trim()}
          onClick={handleImport}
          className="w-full py-1.5 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-medium cursor-pointer"
        >
          Import Home (Chỉ đọc)
        </button>
      </div>

      <div className="p-2.5 rounded-lg border border-zinc-800/70 bg-zinc-950/40 space-y-2 text-zinc-400">
        <div className="font-medium text-zinc-300 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-sky-400" /> Antigravity (AGY)
          </span>
          <span className="text-[10px] text-zinc-500">{capData?.antigravity.version || ''}</span>
        </div>
        <div className="flex flex-wrap gap-1 text-[10px]">
          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
            History: {capData?.antigravity.capabilities.nativeHistoryRead ?? 'unknown'}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
            Resume: {capData?.antigravity.capabilities.nativeResume ?? 'unknown'}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-500 border border-zinc-800">
            Switch: {capData?.antigravity.capabilities.globalAccountSwitch ?? 'unsupported'}
          </span>
        </div>
        <p className="text-[11px]">{capData?.antigravity.notes}</p>
        {capData?.antigravity.installed && (
          <button
            onClick={async () => {
              const trm = await api.createTerminal({ command: 'agy', title: 'agy' });
              onOpenTerminal(trm);
            }}
            className="w-full py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium cursor-pointer"
          >
            Mở Antigravity CLI trong Terminal
          </button>
        )}
      </div>
    </div>
  );
};
