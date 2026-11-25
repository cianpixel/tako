import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { Copy, KeyRound, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';

export const RemotePanel: React.FC = () => {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['remote-devices'], queryFn: api.listRemoteDevices });
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleStartPair = async () => {
    setBusy(true);
    try {
      const res = await api.startPairing();
      setPairCode(res.pair_code);
      setExpiresAt(res.expires_at);
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (id: string, name: string) => {
    if (!confirm(`Thu hồi quyền truy cập của thiết bị "${name}" ngay lập tức?`)) return;
    await api.revokeRemoteDevice(id);
    qc.invalidateQueries({ queryKey: ['remote-devices'] });
  };

  const tailscaleCmd = `tailscale serve --bg http://${location.host}`;

  return (
    <div className="p-2.5 space-y-4 overflow-y-auto h-full text-xs">
      <div className="space-y-2">
        <div className="font-semibold text-zinc-200 flex items-center gap-1.5">
          <Smartphone className="w-3.5 h-3.5 text-emerald-400" /> Mobile Remote Pairing
        </div>
        <p className="text-[11px] text-zinc-400">
          Điện thoại chỉ là remote client vào Go daemon trên máy này. Không chạy agent hay lưu credential provider trên điện thoại.
        </p>

        <button
          onClick={handleStartPair}
          disabled={busy}
          className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5" /> Tạo mã Pairing 6 số (2 phút)
        </button>

        {pairCode && (
          <div className="p-3 rounded-lg border border-emerald-500/40 bg-emerald-950/30 text-center space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-emerald-300">Nhập mã này trên điện thoại</div>
            <div className="text-2xl font-mono font-bold tracking-[0.25em] text-white">{pairCode}</div>
            {expiresAt && <div className="text-[10px] text-zinc-400">Dùng 1 lần · Hết hạn sau 2 phút</div>}
          </div>
        )}
      </div>

      <div className="p-2.5 rounded-lg border border-zinc-800 bg-zinc-950/60 space-y-1.5">
        <div className="font-medium text-zinc-300 flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-sky-400" /> Khuyến nghị: Tailscale HTTPS
        </div>
        <p className="text-[11px] text-zinc-400">
          Dùng <code className="text-zinc-200">tailscale serve</code> để có HTTPS hợp lệ (cài PWA &amp; Clipboard API trên iOS/Android) mà không cần mở port router:
        </p>
        <div className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded p-1.5 font-mono text-[10px] text-emerald-300">
          <span className="flex-1 truncate">{tailscaleCmd}</span>
          <button
            onClick={() => navigator.clipboard?.writeText(tailscaleCmd)}
            title="Copy lệnh"
            className="p-1 text-zinc-400 hover:text-white cursor-pointer"
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="font-semibold text-zinc-200">Thiết bị đã ghép nối</div>
        {(data?.items.length ?? 0) === 0 && (
          <div className="text-[11px] text-zinc-500">Chưa có thiết bị di động nào được ghép nối.</div>
        )}
        {data?.items.map((dev) => {
          const revoked = !!dev.revoked_at;
          return (
            <div
              key={dev.id}
              className={`p-2.5 rounded-lg border space-y-1 ${
                revoked ? 'border-zinc-800/50 bg-zinc-950/40 opacity-55' : 'border-zinc-800 bg-zinc-900/70'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-100">{dev.device_name}</span>
                {revoked ? (
                  <span className="text-[10px] text-red-400">Đã thu hồi</span>
                ) : (
                  <button
                    onClick={() => handleRevoke(dev.id, dev.device_name)}
                    title="Thu hồi quyền"
                    className="p-1 text-zinc-400 hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="text-[10px] text-zinc-500">Quyền: {dev.permissions.join(', ')}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
