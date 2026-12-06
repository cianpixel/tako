import type { SessionSummary, TerminalInfo } from '../api/client';
import { resolveTerminalProvider } from './terminalProvider';

type Accounts = readonly { id: string; provider: string }[];

/** A running PTY is a live agent instance; indexed session IDs are not unique PTY IDs. */
export function liveActivityTerminals(terminals: readonly TerminalInfo[], accounts: Accounts) {
  const seen = new Set<string>();
  return terminals.filter(term => {
    if (term.status !== 'running' || seen.has(term.id) || !resolveTerminalProvider(term, accounts)) return false;
    seen.add(term.id);
    return true;
  });
}

/** Match explicit identities only. Same cwd/provider alone is never a session identity. */
export function terminalActivitySession(
  terminal: TerminalInfo, sessions: readonly SessionSummary[], accounts: Accounts,
): SessionSummary | undefined {
  const provider = resolveTerminalProvider(terminal, accounts);
  const compatible = sessions.filter(session => session.provider === provider &&
    (!terminal.account_id || !session.owner_account?.id || session.owner_account.id === terminal.account_id));
  if (terminal.resumed_session_id && !(terminal.command || '').includes('[CONTEXT HANDOFF')) {
    const resumed = compatible.find(session => session.id === terminal.resumed_session_id);
    if (resumed) return resumed;
    // An unresolved resume is better left unmatched than attributed to another live agent.
    return undefined;
  }
  const native = terminal.native_session_id;
  return native ? compatible.find(session => session.native_session_id === native) : undefined;
}
