import type { PRCheckItem } from '../api/client';

export type CheckState = 'success' | 'failure' | 'pending' | 'cancelled' | 'neutral';
export function checkState(check: Pick<PRCheckItem, 'status' | 'conclusion'>): CheckState {
  const conclusion = check.conclusion?.toUpperCase();
  if (conclusion === 'SUCCESS') return 'success';
  if (['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE', 'ERROR'].includes(conclusion)) return 'failure';
  if (conclusion === 'CANCELLED') return 'cancelled';
  if (['NEUTRAL', 'SKIPPED'].includes(conclusion) || check.status?.toUpperCase() === 'COMPLETED') return 'neutral';
  return 'pending';
}
export function checksState(checks: readonly Pick<PRCheckItem, 'status' | 'conclusion'>[]): CheckState | undefined {
  const states = checks.map(checkState);
  return (['failure', 'pending', 'cancelled', 'success', 'neutral'] as const).find(state => states.includes(state));
}
