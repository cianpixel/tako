import React from "react";
import type { AccountQuota } from "../api/client";
import { useTranslation } from "../i18n";
import { AntigravityIcon } from "./ProviderIcons";
import type { UsagePercentMode } from "./UsagePanel";
import { formatResetCountdown } from "./UsagePanel";

export const AntigravityStatusUsage: React.FC<{
  quota: AccountQuota;
  mode: UsagePercentMode;
}> = ({ quota, mode }) => {
  const { t } = useTranslation();
  const meters = quota.buckets?.length
    ? quota.buckets.map((bucket) => ({
        ...bucket,
        label: bucket.name,
        groupLabel: bucket.group || bucket.name.replace(/\s*\([^)]*\)$/, ""),
        windowLabel:
          bucket.window_minutes === 300
            ? "5h"
            : bucket.window_minutes === 10080
              ? "7d"
              : bucket.window_minutes === 43200
                ? "30d"
                : bucket.window_name || "",
      }))
    : (
        [
          ["5h", quota.session_window],
          ["7d", quota.weekly_window],
          ["30d", quota.monthly_window],
        ] as const
      ).flatMap(([label, window]) =>
        window
          ? [
              {
                ...window,
                id: label,
                label,
                groupLabel: "",
                windowLabel: label,
              },
            ]
          : [],
      );
  const groups = new Map<string, (typeof meters)[number][]>();
  for (const meter of meters) {
    const group = groups.get(meter.groupLabel) ?? [];
    group.push(meter);
    groups.set(meter.groupLabel, group);
  }

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
      <AntigravityIcon className="w-3 h-3 shrink-0" />
      {quota.status !== "ok" || meters.length === 0 ? (
        <span className="text-[#737373]" title={quota.error}>
          {t("usage.quotaUnavailable", "Quota unavailable")}
        </span>
      ) : (
        [...groups].map(([label, group], index) => (
          <span
            key={label}
            className="flex items-center gap-1.5 whitespace-nowrap"
          >
            {index > 0 && (
              <span className="text-white/[0.2]" aria-hidden="true">
                ·
              </span>
            )}
            {label && (
              <span className="text-[10px] text-[#acacac]" title={label}>
                {label.replace(/\s+models?$/i, "").replace(/\s+and\s+/gi, "/")}
              </span>
            )}
            {group
              .sort(
                (a, b) =>
                  (a.window_minutes || Infinity) -
                  (b.window_minutes || Infinity),
              )
              .map((meter) => {
                const percent =
                  mode === "remaining"
                    ? meter.remaining_percent
                    : meter.used_percent;
                const value = Math.max(0, Math.min(100, percent));
                const reset = meter.resets_at
                  ? ` · ${t("usage.resetsIn", "Resets in {{time}}", {
                      time: formatResetCountdown(meter.resets_at) ?? "",
                    })}`
                  : "";
                return (
                  <span
                    key={meter.id}
                    className="flex items-center gap-1 whitespace-nowrap"
                    title={`${meter.label} · ${mode === "remaining" ? t("usage.leftPct", "Left %") : t("usage.usedPct", "Used %")}: ${Math.round(value)}%${reset}`}
                  >
                    {meter.windowLabel && (
                      <span className="text-[10px] text-[#737373]">
                        {meter.windowLabel}
                      </span>
                    )}
                    <span className="w-4 h-1 rounded-full bg-white/[0.1] overflow-hidden inline-block">
                      <span
                        className="block h-full bg-[#e5e5e5]"
                        style={{ width: `${value}%` }}
                      />
                    </span>
                    <span className="text-[#e5e5e5]">{Math.round(value)}%</span>
                  </span>
                );
              })}
          </span>
        ))
      )}
    </span>
  );
};
