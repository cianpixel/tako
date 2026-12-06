export interface RelaySettings {
  enabled: boolean;
  p2p_timeout_ms: number;
  batch_ms: number;
  queue_limit_mib: number;
  max_inflight: number;
}
export const DEFAULT_RELAY_SETTINGS: RelaySettings = {
  enabled: true,
  p2p_timeout_ms: 5000,
  batch_ms: 20,
  queue_limit_mib: 4,
  max_inflight: 8,
};
export function normalizeRelaySettings(value?: Partial<RelaySettings> | null): RelaySettings {
  const integer = (key: keyof RelaySettings, min: number, max: number) => {
    const n = value?.[key];
    return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max
      ? n
      : (DEFAULT_RELAY_SETTINGS[key] as number);
  };
  return {
    enabled: typeof value?.enabled === 'boolean' ? value.enabled : true,
    p2p_timeout_ms: integer('p2p_timeout_ms', 1000, 30000),
    batch_ms: integer('batch_ms', 0, 100),
    queue_limit_mib: integer('queue_limit_mib', 1, 16),
    max_inflight: integer('max_inflight', 1, 32),
  };
}
