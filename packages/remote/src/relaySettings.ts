export interface RelaySettings {
  enabled: boolean;
  queue_limit_mib: number;
}
export const DEFAULT_RELAY_SETTINGS: RelaySettings = {
  enabled: true,
  queue_limit_mib: 4,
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
    queue_limit_mib: integer('queue_limit_mib', 1, 16),
  };
}
