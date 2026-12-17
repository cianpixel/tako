import type { TerminalInfo } from '../api/client';
import { terminalWorkspaceTitle } from '../components/TerminalPaneHeader';
import { resolveTerminalProvider } from './terminalProvider';

type Assignment = { group: string; ordinal: number };
export type ShellTabAssignments = Map<string, Assignment>;

/** Keep the ordinals of surviving shell tabs when a sibling closes or tabs are reordered. */
export function shellTabLabels(terminals: readonly TerminalInfo[], accounts: readonly { id: string; provider: string }[], assignments: ShellTabAssignments): Map<string, string> {
  const shells = terminals.filter(tab => !resolveTerminalProvider(tab, accounts) &&
    /^(powershell|pwsh|cmd(?:\.exe)?|bash|zsh|terminal)$/i.test(tab.title.trim()));
  const groups = new Map<string, TerminalInfo[]>();
  for (const tab of shells) {
    const group = terminalWorkspaceTitle(tab.title, tab.cwd).toLowerCase();
    groups.set(group, [...(groups.get(group) ?? []), tab]);
  }
  const eligible = new Map(shells.map(tab => [tab.id, terminalWorkspaceTitle(tab.title, tab.cwd).toLowerCase()]));
  for (const [id, assignment] of assignments) if (eligible.get(id) !== assignment.group) assignments.delete(id);
  const labels = new Map<string, string>();
  for (const [group, tabs] of groups) {
    const ordered = [...tabs].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const used = new Set(ordered.map(tab => assignments.get(tab.id)?.ordinal).filter((value): value is number => value !== undefined));
    for (const tab of ordered) {
      if (!assignments.has(tab.id)) {
        let ordinal = 1; while (used.has(ordinal)) ordinal++;
        assignments.set(tab.id, { group, ordinal }); used.add(ordinal);
      }
      const ordinal = assignments.get(tab.id)!.ordinal;
      if (ordered.length > 1 && ordinal > 1) labels.set(tab.id, `${terminalWorkspaceTitle(tab.title, tab.cwd)} · ${ordinal}`);
    }
  }
  return labels;
}
