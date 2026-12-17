import type { TerminalInfo } from '../api/client';

/** Only a short interruption of an existing subscription may produce replay alerts. */
export function isRecentAgentReplay(replay: boolean, resumeFromSeq: number, timestamp: number, now: number): boolean {
  return replay && resumeFromSeq > 0 && Number.isFinite(timestamp) && now - timestamp >= 0 && now - timestamp < 15_000;
}

/** An answered prompt, a newer revision or another turn is not the replayed event. */
export function isCurrentReplayedTransition(updated: TerminalInfo, current: TerminalInfo | undefined): boolean {
  return typeof updated.activity_revision === 'number' && !!current && current.id === updated.id &&
    current.status === 'running' && (updated.activity_state === 'permission' || updated.activity_state === 'failed') &&
    current.activity_state === updated.activity_state && current.activity_revision === updated.activity_revision &&
    current.activity_turn_id === updated.activity_turn_id;
}
