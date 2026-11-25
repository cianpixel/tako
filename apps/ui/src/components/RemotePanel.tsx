import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { showConfirm } from './AppDialog';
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
    const ok = await showConfirm({
      title: `Thu hồi thiết bị "${name}"?`,
      description: 'Thiết bị này sẽ bị đăng xuất và ngắt quyền điều khiển terminal ngay lập tức.',
      confirmLabel: 'Thu hồi quyền',
      danger: true,
    });
    if (!ok) return;
    await api.revokeRemoteDevice(id);
    qc.invalidateQueries({ queryKey: ['remote-devices'] });
  };

  const tailscaleCmd = `tailscale serve --bg http://${location.host}`;

  return (
    <div className="p-3 space-y-4 overflow-y-auto h-full text-xs bg-[#141416]">
      <div className="space-y-2.5">
        <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
          <Smartphone className="w-3.5 h-3.5 text-[#a3a3a3]" /> Mobile Remote Pairing
        </div>
        <p className="text-[11px] text-[#8a8a90] leading-relaxed">
          Điện thoại là remote client kết nối vào Go daemon trên máy này. Không chạy agent hay lưu credential provider trên điện thoại.
        </p>

        <button
          onClick={handleStartPair}
          disabled={busy}
          className="w-full py-2 rounded-lg bg-[#f0f0f0] hover:bg-white disabled:opacity-40 text-[#141414] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5" /> Tạo mã Pairing 6 số (2 phút)
        </button>

        {pairCode && (
          <div className="p-3 rounded-lg border border-white/[0.12] bg-[#1c1c20] text-center space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-[#9e9e9e]">Nhập mã này trên điện thoại</div>
            <div className="text-2xl font-mono font-bold tracking-[0.25em] text-[#f0f0f0]">{pairCode}</div>
            {expiresAt && <div className="text-[10px] text-[#737373]">Dùng 1 lần · Hết hạn sau 2 phút</div>}
          </div>
        )}
      </div>

      <div className="p-3 rounded-lg border border-white/[0.07] bg-[#111113] space-y-1.5">
        <div className="font-medium text-[#d4d4d4] flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-[#a3a3a3]" /> Khuyến nghị: Tailscale HTTPS
        </div>
        <p className="text-[11px] text-[#8a8a90] leading-relaxed">
          Dùng <code className="text-[#e5e5e5]">tailscale serve</code> để có HTTPS hợp lệ (cài PWA &amp; Clipboard API trên iOS/Android) mà không cần mở port router:
        </p>
        <div className="flex items-center gap-1 bg-[#18181b] border border-white/[0.07] rounded-lg p-1.5 font-mono text-[10px] text-[#d4d4d4]">
          <span className="flex-1 truncate">{tailscaleCmd}</span>
          <button
            onClick={() => navigator.clipboard?.writeText(tailscaleCmd)}
            title="Copy lệnh"
            className="p-1 text-[#8a8a90] hover:text-white cursor-pointer"
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="font-medium text-[#e5e5e5]">Thiết bị đã ghép nối</div>
        {(data?.items.length ?? 0) === 0 && (
          <div className="text-[11px] text-[#737373]">Chưa có thiết bị di động nào được ghép nối.</div>
        )}
        {data?.items.map((dev) => {
          const revoked = !!dev.revoked_at;
          return (
            <div
              key={dev.id}
              className={`p-2.5 rounded-lg border space-y-1 ${
                revoked ? 'border-white/[0.04] bg-[#101012] opacity-55' : 'border-white/[0.07] bg-[#1a1a1d]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#f0f0f0]">{dev.device_name}</span>
                {revoked ? (
                  <span className="text-[10px] text-red-400">Đã thu hồi</span>
                ) : (
                  <button
                    onClick={() => handleRevoke(dev.id, dev.device_name)}
                    title="Thu hồi quyền"
                    className="p-1 text-[#8a8a90] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="text-[10px] text-[#737373]">Quyền: {dev.permissions.join(', ')}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
