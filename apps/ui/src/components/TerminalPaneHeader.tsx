import React, { useState } from 'react';
import { SquareSplitVertical, Terminal, X } from 'lucide-react';
import { AntigravityIcon, CmdIcon, GitBashIcon, OpenAIIcon, PowerShellIcon } from './ProviderIcons';
import { useTranslation } from '../i18n';
import { InlineTitleInput } from './InlineTitleInput';

interface TerminalPaneHeaderProps {
  title: string;
  command?: string;
  shell?: string;
  paneTitle?: string;
  provider: string | null;
  cwd: string;
  focused: boolean;
  pinned: boolean;
  onRename: (title: string) => void;
  onSplit: () => void;
  onClose: () => void;
}

export function terminalWorkspaceTitle(title: string, cwd: string): string {
  return /^(powershell|pwsh|cmd(?:\.exe)?|bash|zsh|terminal|codex|antigravity)$/i.test(title)
    ? cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || title
    : title;
}

/** Orca's reserved 24px title row keeps pane actions clear of terminal output. */
export function TerminalPaneHeader({ title, command, shell: shellName, paneTitle, provider, cwd, focused, pinned, onRename, onSplit, onClose }: TerminalPaneHeaderProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const shell = `${shellName || ''} ${command || ''} ${title}`.toLowerCase();
  const isPowerShell = /powershell|pwsh/.test(shell);
  const isCmd = /\bcmd(?:\.exe)?\b/.test(shell);
  const isBash = /bash/.test(shell);
  const label = provider === 'codex' ? 'Codex' : provider === 'antigravity' ? 'Antigravity' : isPowerShell ? 'powershell' : isCmd ? 'cmd' : isBash ? 'bash' : 'terminal';
  const Icon = provider === 'codex' ? OpenAIIcon : provider === 'antigravity' ? AntigravityIcon : isPowerShell ? PowerShellIcon : isCmd ? CmdIcon : isBash ? GitBashIcon : Terminal;
  const displayTitle = paneTitle || terminalWorkspaceTitle(title, cwd);
  return (
    <div className="terminal-pane-header" data-focused={focused || undefined}>
      {editing ? <InlineTitleInput value={displayTitle} label={t('app.editPaneTitle', 'Edit pane title')} onCancel={() => setEditing(false)} onCommit={(next) => { setEditing(false); onRename(next); }} /> : <div className="terminal-pane-identity" title={`${title}\n${cwd}`}>
        <Icon className="size-3 shrink-0 opacity-80" />
        <span className="terminal-pane-labels">
        <button type="button" className="terminal-pane-title" aria-label={`${t('app.editPaneTitle', 'Edit pane title')}: ${displayTitle}`} onClick={() => setEditing(true)}>{displayTitle}</button>
        <span className="terminal-pane-shell">{label}</span>
        </span>
      </div>}
      <div className="terminal-pane-actions">
        <button type="button" onClick={onSplit} title={t('app.splitVerticalShort', 'Split Right')} aria-label={t('app.splitVerticalShort', 'Split Right')}><SquareSplitVertical className="size-3" /></button>
        {!pinned && <button type="button" onClick={onClose} title={t('app.closeTab', 'Close Tab')} aria-label={t('app.closeTab', 'Close Tab')}><X className="size-3" /></button>}
      </div>
    </div>
  );
}
