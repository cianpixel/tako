import {useDocumentVisible} from '../hooks/useDocumentVisible';
import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AccountQuota, api, RateLimitWindow } from '../api/client';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';
import { pushSyncedPref } from '../utils/syncedPrefs';
import { shortPlanLabel } from '../utils/accountPlans';
import {
  Activity,
  ArrowUpDown,
  BarChart3,
  Clock,
  Coins,
  Cpu,
  FolderGit2,
  Layers,
  RefreshCw,
} from 'lucide-react';

export type UsagePercentMode = 'remaining' | 'used';

const USAGE_DISPLAY_MODE_KEY = 'tako_usage_display_mode_v1';

export function loadUsagePercentMode(): UsagePercentMode {
  const v = localStorage.getItem(USAGE_DISPLAY_MODE_KEY);
  return v === 'used' ? 'used' : 'remaining';
}

export function saveUsagePercentMode(mode: UsagePercentMode) {
  localStorage.setItem(USAGE_DISPLAY_MODE_KEY, mode);
  pushSyncedPref('usage_display_mode', mode);
  window.dispatchEvent(new CustomEvent('tako:usage-mode-updated', { detail: mode }));
}

export function useUsagePercentMode(): UsagePercentMode {
  const [mode, setMode] = useState<UsagePercentMode>(() => loadUsagePercentMode());
  useEffect(() => {
    const onUpdated = () => setMode(loadUsagePercentMode());
    window.addEventListener('tako:usage-mode-updated', onUpdated);
    return () => window.removeEventListener('tako:usage-mode-updated', onUpdated);
  }, []);
  return mode;
}

export function formatResetCountdown(resetsAt?: number): string | null {
  if (!resetsAt || resetsAt <= 0) return null;
  const diffMs = resetsAt - Date.now();
  if (diffMs <= 0) return 'now';
  const totalMins = Math.ceil(diffMs / 60000);
  if (totalMins < 60) return `${totalMins}m`;
  const totalHours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (totalHours < 24) {
    return mins > 0 ? `${totalHours}h ${mins}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

export function formatCompactTokens(n: number): string {
  if (!n || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatUSD(usd: number): string {
  if (!usd || usd <= 0) return '$0.00';
  if (usd < 0.01) return `<$0.01`;
  return `$${usd.toFixed(2)}`;
}

function getBarColorClass(usedPercent: number): string {
  if (usedPercent >= 90) return 'bg-red-400';
  if (usedPercent >= 75) return 'bg-amber-400';
  return 'bg-[#e5e5e5]';
}

export const QuotaMeterRow: React.FC<{
  label: string;
  window?: RateLimitWindow | null;
  mode: UsagePercentMode;
  compact?: boolean;
}> = ({ label, window: win, mode, compact = false }) => {
  const { t } = useTranslation();
  if (!win) return null;
  const val = mode === 'remaining' ? win.remaining_percent : win.used_percent;
  const barWidth = Math.max(0, Math.min(100, val));
  const resetStr = formatResetCountdown(win.resets_at);

  return (
    <div className={compact ? 'space-y-0.5 min-w-0' : 'space-y-1 min-w-0'}>
      <div className={`flex items-center justify-between gap-2 ${compact ? 'text-[10.5px]' : 'text-[11px]'}`}>
        <span className="text-[#c4c4c4] font-medium truncate">{label}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          {resetStr && (
            <span className="text-[10px] text-[#737373] font-mono">
              {compact ? resetStr : t('usage.resetsIn', 'Resets in {{time}}', { time: resetStr })}
            </span>
          )}
          <span className="font-mono font-semibold text-[#f0f0f0] tabular-nums">
            {Math.round(val)}%{compact ? '' : ` ${mode === 'remaining' ? t('accounts.left', 'left') : t('accounts.used', 'used')}`}
          </span>
        </div>
      </div>
      <div className={`${compact ? 'h-1' : 'h-1.5'} w-full rounded-full bg-white/[0.07] overflow-hidden`}>
        <div
          className={`h-full rounded-full transition-all duration-300 ${getBarColorClass(win.used_percent)}`}
          style={{ width: `${barWidth}%` }}
        />
      </div>
    </div>
  );
};

export const AccountQuotaCard: React.FC<{
  quota: AccountQuota;
  mode: UsagePercentMode;
}> = ({ quota, mode }) => {
  const { t } = useTranslation();
  const isCodex = quota.provider === 'codex';
  return (
    <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            {isCodex ? (
              <OpenAIIcon className="w-3.5 h-3.5 text-[#f0f0f0] shrink-0" />
            ) : (
              <AntigravityIcon className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="text-xs font-semibold text-[#f0f0f0] truncate">{quota.display_name}</span>
            {quota.is_default && (
              <span className="px-1.5 py-0.2 rounded text-[10px] bg-white/[0.08] text-[#d4d4d4]">Active</span>
            )}
            {(quota.plan_label || quota.plan_type) && (
              <span title={quota.plan_label || quota.plan_type} className="px-1.5 py-0.2 rounded text-[10px] bg-white/[0.05] border border-white/[0.07] text-[#acacac] capitalize">
                {shortPlanLabel((quota.plan_label || quota.plan_type)!)}
              </span>
            )}
          </div>
          {quota.email &&
            quota.email.trim().toLowerCase() !== quota.display_name.trim().toLowerCase() && (
              <div className="text-[11px] text-[#acacac] truncate mt-0.5">{quota.email}</div>
            )}
          {quota.cached && (
            <div className="text-[11px] text-[#acacac] mt-0.5" title={new Date(quota.updated_at).toLocaleString()}>
              {t('usage.agyCachedReading', 'Last recorded usage · select this account to refresh')}
            </div>
          )}
        </div>
      </div>

      {quota.status !== 'ok' ? (
        <div className="text-[11px] text-[#acacac] bg-white/[0.03] border border-white/[0.06] rounded-lg px-2.5 py-1.5">
          {quota.error || t('usage.quotaUnavailable', 'Quota unavailable')}
        </div>
      ) : (
        <div className="space-y-2">
          {quota.buckets && quota.buckets.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2">
              {quota.buckets.map((b) => (
                <QuotaMeterRow
                  key={b.id}
                  label={b.name}
                  mode={mode}
                  window={{
                    used_percent: b.used_percent,
                    remaining_percent: b.remaining_percent,
                    window_minutes: b.window_minutes,
                    resets_at: b.resets_at,
                  }}
                />
              ))}
            </div>
          ) : (
            <>
              <QuotaMeterRow label={t('usage.limit5h', '5-hour limit (5h)')} window={quota.session_window} mode={mode} />
              <QuotaMeterRow label={t('usage.limit7d', 'Weekly limit (7d)')} window={quota.weekly_window} mode={mode} />
              <QuotaMeterRow label={t('usage.limit30d', 'Monthly limit (30d)')} window={quota.monthly_window} mode={mode} />
            </>
          )}

          {isCodex && (quota.credits_balance !== undefined || (quota.reset_credits ?? 0) > 0) && (
            <div className="pt-1.5 border-t border-white/[0.06] flex items-center justify-between text-[11px] text-[#acacac]">
              <span>Credits</span>
              <span className="font-mono text-[#c4c4c4]">
                {quota.credits_balance ?? '0'} credits
                {(quota.reset_credits ?? 0) > 0 ? ` · ${quota.reset_credits} resets` : ''}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const UsagePanel: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const visible=useDocumentVisible();
  const qc = useQueryClient();
  const { t } = useTranslation();
  const [range, setRange] = useState<'7d' | '30d' | '90d' | 'all'>('30d');
  const mode = useUsagePercentMode();
  const [refreshing, setRefreshing] = useState(false);
  const [subTab, setSubTab] = useState<'quotas' | 'analytics'>('quotas');

  const usageQ = useQuery({
    queryKey: ['usage', range],
    queryFn: () => api.getUsage(range, false),
    enabled:visible,staleTime:30_000,refetchOnWindowFocus:true,refetchIntervalInBackground:false,
    refetchInterval: 60_000,
  });

  const handleToggleMode = () => {
    const next: UsagePercentMode = mode === 'remaining' ? 'used' : 'remaining';
    saveUsagePercentMode(next);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await api.getUsage(range, true);
      qc.setQueryData(['usage', range], fresh);
    } finally {
      setRefreshing(false);
    }
  };

  const snap = usageQ.data;
  const summary = snap?.summary;
  const daily = snap?.daily ?? [];
  const maxDailyTokens = Math.max(1, ...daily.map((d) => d.total_tokens));

  return (
    <div className="flex flex-col h-full bg-[#171717] text-xs select-none overflow-hidden">
      {/* Top Header & Controls */}
      <div className="p-3 border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0a0a0a] border border-white/[0.08]">
          <button
            type="button"
            onClick={() => setSubTab('quotas')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              subTab === 'quotas' ? 'bg-[#262626] text-[#f0f0f0]' : 'text-[#acacac] hover:text-[#e5e5e5]'
            }`}
          >
            {t('usage.rateLimitsTab', 'Rate Limits')}
          </button>
          <button
            type="button"
            onClick={() => setSubTab('analytics')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              subTab === 'analytics' ? 'bg-[#262626] text-[#f0f0f0]' : 'text-[#acacac] hover:text-[#e5e5e5]'
            }`}
          >
            {t('usage.tokensCostTab', 'Tokens & Cost')}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {subTab === 'quotas' ? (
            <button
              type="button"
              onClick={handleToggleMode}
              title={t('usage.toggleModeTooltip', 'Switch between Remaining (%) and Used (%)')}
              className="px-2 py-1 rounded-md bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[11px] text-[#c4c4c4] hover:text-[#f0f0f0] flex items-center gap-1 cursor-pointer"
            >
              <span>{mode === 'remaining' ? t('usage.leftPct', 'Left %') : t('usage.usedPct', 'Used %')}</span>
              <ArrowUpDown className="w-3 h-3 text-[#acacac]" />
            </button>
          ) : (
            <div className="flex items-center p-0.5 rounded-md bg-[#0a0a0a] border border-white/[0.07] text-[10px]">
              {(['7d', '30d', '90d', 'all'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={`px-1.5 py-0.5 rounded uppercase font-mono cursor-pointer ${
                    range === r ? 'bg-[#262626] text-[#f0f0f0]' : 'text-[#737373] hover:text-[#c4c4c4]'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing || usageQ.isFetching}
            title={t('usage.refreshTooltip', 'Refresh usage now')}
            className="p-1.5 rounded-md bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-[#c4c4c4] hover:text-[#f0f0f0] disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing || usageQ.isFetching ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-4">
        {usageQ.isLoading && !snap ? (
          <div className="py-12 text-center text-[#737373] space-y-2">
            <RefreshCw className="w-4 h-4 animate-spin mx-auto text-[#acacac]" />
            <div className="text-[11px]">{t('usage.loading', 'Fetching account rate limits & token analytics…')}</div>
          </div>
        ) : subTab === 'quotas' ? (
          <>
            {/* Live Rate Limits Section (Codex & Antigravity) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#acacac]">
                  {t('usage.codexPlanLimits', 'Codex Plan Limits ({{count}})', {
                    count: snap?.codex_accounts?.length ?? 0,
                  })}
                </span>
                {snap?.updated_at && (
                  <span className="text-[10px] text-[#737373] font-mono">
                    {t('usage.updatedAt', 'Updated {{time}}', {
                      time: new Date(snap.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                    })}
                  </span>
                )}
              </div>

              {(snap?.codex_accounts ?? []).length === 0 ? (
                <div className="p-3 rounded-xl border border-white/[0.07] bg-[#141414] text-[11px] text-[#737373]">
                  {t('usage.noCodexAccounts', 'No Codex accounts connected yet.')}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {(snap?.codex_accounts ?? []).map((q) => (
                    <AccountQuotaCard key={q.account_id} quota={q} mode={mode} />
                  ))}
                </div>
              )}
            </div>

            {(() => {
              const agyList =
                snap?.antigravity_accounts && snap.antigravity_accounts.length > 0
                  ? snap.antigravity_accounts
                  : snap?.antigravity
                    ? [snap.antigravity]
                    : [];
              if (agyList.length === 0) return null;
              return (
                <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#acacac]">
                    {t('usage.agyQuotaPools', 'Antigravity (AGY) Quota Pools ({{count}})', {
                      count: agyList.length,
                    })}
                  </span>
                  <div className="space-y-2.5">
                    {agyList.map((q) => (
                      <AccountQuotaCard key={q.account_id} quota={q} mode={mode} />
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Quick Summary Teaser at Bottom of Quotas Tab */}
            {summary && summary.total_tokens > 0 && (
              <div className="pt-2 border-t border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setSubTab('analytics')}
                  className="w-full p-3 rounded-xl border border-white/[0.08] bg-[#141414] hover:bg-[#1c1c1c] transition-colors flex items-center justify-between text-left cursor-pointer"
                >
                  <div className="space-y-0.5">
                    <div className="text-[11px] text-[#acacac]">
                      {t('usage.totalUsageRange', 'Total usage ({{range}})', { range: summary.range.toUpperCase() })}
                    </div>
                    <div className="text-xs font-semibold text-[#f0f0f0] font-mono">
                      {formatCompactTokens(summary.total_tokens)} tokens · ~{formatUSD(summary.estimated_cost_usd)}
                    </div>
                  </div>
                  <span className="text-[11px] text-[#acacac] hover:text-[#f0f0f0]">
                    {t('usage.detailsLink', 'Details →')}
                  </span>
                </button>
              </div>
            )}
          </>
        ) : (
          /* SUBTAB 2: TOKEN ANALYTICS & COST BREAKDOWN (Tako UsageOverviewPane / CodexUsagePane style) */
          <div className="space-y-4">
            {/* 4 Key Metric Cards */}
            <div className={`grid ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'} gap-2.5`}>
              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-1">
                <div className="flex items-center justify-between text-[#acacac]">
                  <span className="text-[11px]">{t('usage.totalTokensCard', 'Total Tokens')}</span>
                  <Layers className="w-3.5 h-3.5" />
                </div>
                <div className="text-sm font-semibold text-[#f0f0f0] font-mono tabular-nums">
                  {formatCompactTokens(summary?.total_tokens ?? 0)}
                </div>
                <div className="text-[10px] text-[#737373] font-mono">
                  In: {formatCompactTokens(summary?.input_tokens ?? 0)} · Out: {formatCompactTokens(summary?.output_tokens ?? 0)}
                </div>
              </div>

              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-1">
                <div className="flex items-center justify-between text-[#acacac]">
                  <span className="text-[11px]">{t('usage.estApiValueCard', 'Est. API Value')}</span>
                  <Coins className="w-3.5 h-3.5" />
                </div>
                <div className="text-sm font-semibold text-[#f0f0f0] font-mono tabular-nums">
                  {formatUSD(summary?.estimated_cost_usd ?? 0)}
                </div>
                <div className="text-[10px] text-[#737373]">
                  {t('usage.estApiValueSub', 'Equivalent standard API pricing')}
                </div>
              </div>

              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-1">
                <div className="flex items-center justify-between text-[#acacac]">
                  <span className="text-[11px]">{t('usage.cacheHitRateCard', 'Cache Hit Rate')}</span>
                  <Cpu className="w-3.5 h-3.5" />
                </div>
                <div className="text-sm font-semibold text-[#f0f0f0] font-mono tabular-nums">
                  {summary && summary.input_tokens > 0
                    ? `${Math.round((summary.cached_input_tokens / summary.input_tokens) * 100)}%`
                    : '0%'}
                </div>
                <div className="text-[10px] text-[#737373] font-mono">
                  Cached: {formatCompactTokens(summary?.cached_input_tokens ?? 0)}
                </div>
              </div>

              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-1">
                <div className="flex items-center justify-between text-[#acacac]">
                  <span className="text-[11px]">{t('usage.activityCard', 'Activity')}</span>
                  <Activity className="w-3.5 h-3.5" />
                </div>
                <div className="text-sm font-semibold text-[#f0f0f0] font-mono tabular-nums">
                  {summary?.sessions ?? 0} sessions
                </div>
                <div className="text-[10px] text-[#737373] font-mono">
                  {summary?.events ?? 0} turns/events
                </div>
              </div>
            </div>

            {/* Daily Token Bar Chart */}
            {daily.length > 0 && (
              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#e5e5e5] flex items-center gap-1.5">
                    <BarChart3 className="w-3.5 h-3.5 text-[#acacac]" />
                    {t('usage.dailyChartTitle', 'Daily Token Usage')}
                  </span>
                  <span className="text-[10px] font-mono text-[#737373]">
                    {t('usage.activeDaysCount', '{{count}} active days', { count: daily.length })}
                  </span>
                </div>
                <div className="h-24 flex items-end gap-1 pt-2 px-1 border-b border-white/[0.06]">
                  {daily.slice(-21).map((d) => {
                    const hPct = Math.max(6, Math.round((d.total_tokens / maxDailyTokens) * 100));
                    return (
                      <div
                        key={d.day}
                        title={`${d.day}: ${formatCompactTokens(d.total_tokens)} tokens (${formatUSD(d.estimated_cost_usd)})`}
                        className="flex-1 min-w-[6px] h-full flex flex-col justify-end group"
                      >
                        <div
                          className="w-full rounded-t bg-[#acacac] group-hover:bg-[#f0f0f0] transition-all"
                          style={{ height: `${hPct}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono text-[#737373]">
                  <span>{daily.slice(-21)[0]?.day}</span>
                  <span>{daily[daily.length - 1]?.day}</span>
                </div>
              </div>
            )}

            {/* Breakdown By Model */}
            {(snap?.model_breakdown ?? []).length > 0 && (
              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#e5e5e5]">
                    {t('usage.byModelTitle', 'By Model')}
                  </span>
                  {summary?.top_model && (
                    <span className="text-[10px] font-mono text-[#acacac]">Top: {summary.top_model}</span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {(snap?.model_breakdown ?? []).map((m) => {
                    const share = summary?.total_tokens ? Math.round((m.total_tokens / summary.total_tokens) * 100) : 0;
                    return (
                      <div key={m.key} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-mono text-[#d4d4d4] truncate">{m.label}</span>
                          <span className="font-mono text-[#acacac] shrink-0">
                            {formatCompactTokens(m.total_tokens)} ({formatUSD(m.estimated_cost_usd)})
                          </span>
                        </div>
                        <div className="h-1 w-full rounded-full bg-white/[0.06] overflow-hidden">
                          <div className="h-full rounded-full bg-[#c4c4c4]" style={{ width: `${Math.max(2, share)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Breakdown By Project */}
            {(snap?.project_breakdown ?? []).length > 0 && (
              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#e5e5e5] flex items-center gap-1.5">
                    <FolderGit2 className="w-3.5 h-3.5 text-[#acacac]" />
                    {t('usage.byProjectTitle', 'By Project')}
                  </span>
                  {summary?.top_project && (
                    <span className="text-[10px] font-mono text-[#acacac]">Top: {summary.top_project}</span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {(snap?.project_breakdown ?? []).map((p) => (
                    <div key={p.key} className="flex items-center justify-between text-[11px] py-0.5">
                      <span className="text-[#d4d4d4] truncate">{p.label}</span>
                      <span className="font-mono text-[#acacac] shrink-0">
                        {p.sessions} sess · {formatCompactTokens(p.total_tokens)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Recent Sessions Usage Table */}
            {(snap?.recent_sessions ?? []).length > 0 && (
              <div className="p-3 rounded-xl border border-white/[0.08] bg-[#141414] space-y-2">
                <span className="text-[11px] font-semibold text-[#e5e5e5] flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#acacac]" />
                  {t('usage.recentSessionsTitle', 'Recent Sessions')}
                </span>
                <div className="divide-y divide-white/[0.06]">
                  {(snap?.recent_sessions ?? []).slice(0, 10).map((s) => (
                    <div key={s.session_id} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[#e5e5e5] truncate">{s.project_label}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-white/[0.05] text-[#acacac] truncate">
                            {s.model}
                          </span>
                        </div>
                        <div className="text-[10px] text-[#737373] font-mono">
                          {s.events} events · In {formatCompactTokens(s.input_tokens)} / Out {formatCompactTokens(s.output_tokens)}
                        </div>
                      </div>
                      <div className="text-right shrink-0 font-mono">
                        <div className="text-[#f0f0f0] font-medium">{formatCompactTokens(s.total_tokens)}</div>
                        <div className="text-[10px] text-[#737373]">{formatUSD(s.estimated_cost_usd)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
