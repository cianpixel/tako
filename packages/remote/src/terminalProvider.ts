export type TerminalProvider = 'codex' | 'antigravity';

/** Session titles describe the task, so they must never override the launched CLI. */
export function resolveTerminalProvider(
  terminal: { command?: string; title?: string; account_id?: string | null } | null | undefined,
  accounts: readonly { id: string; provider: string }[] = [],
): TerminalProvider | null {
  if (!terminal) return null;
  const command = terminal.command?.trim() || '';
  const executable = /^(?:&\s+|call\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))/i.exec(command);
  const name = (executable?.[1] || executable?.[2] || executable?.[3] || '')
    .split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  if (name === 'codex') return 'codex';
  if (name === 'agy' || name === 'antigravity') return 'antigravity';

  const provider = accounts.find(account => account.id === terminal.account_id)?.provider;
  if (provider === 'codex' || provider === 'antigravity') return provider;

  // Legacy terminal records can lack both command and account metadata. Only
  // recognize an explicit CLI label; arbitrary task text is not provider evidence.
  if (!command) {
    const title = terminal.title?.trim() || '';
    if (/^codex(?:\s|$)/i.test(title)) return 'codex';
    if (/^(?:agy|antigravity)(?:\s|$)/i.test(title)) return 'antigravity';
  }
  return null;
}
