import { api } from '../api/client';
export type SessionListParams = Parameters<typeof api.listSessions>[0];
export function sessionListOptions(params: SessionListParams = {}) {
  const filters: SessionListParams = {};
  for (const key of ['project_id', 'provider', 'account_id', 'q'] as const) {
    const value = params[key]?.trim();
    if (value) filters[key] = value;
  }
  return {
    queryKey: Object.keys(filters).length
      ? (['sessions', 'filtered', filters] as const)
      : (['sessions', 'all'] as const),
    queryFn: () => api.listSessions(filters),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  };
}
