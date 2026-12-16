import { patchSyncedPref } from './syncedPrefs';

export type UILanguage = 'en' | 'vi';
export type DefaultLaunchAgent = 'codex' | 'shell' | 'none';
export type DefaultShellType = 'system' | 'bash' | 'zsh' | 'powershell' | 'pwsh' | 'cmd';
export type CloseWindowBehavior = 'tray' | 'quit';
export type CursorStyleType = 'block' | 'bar' | 'underline';
export type AgentPermissionMode = 'default' | 'auto-edit' | 'full-access';
export type AgentId = 'codex' | 'antigravity';
export interface CustomAgentConfig { id: string; name: string; command: string; enabled: boolean }
export type NotificationSoundPreset =
  | 'system'
  | 'two-tone'
  | 'bong'
  | 'thump'
  | 'blip'
  | 'sonar'
  | 'blop'
  | 'ding'
  | 'clack'
  | 'beep'
  | 'none';

export interface NotificationSettings {
  enabled: boolean;
  agentTaskComplete: boolean;
  agentNeedsInput: boolean;
  agentFailed: boolean;
  desktopNotifications: boolean;
  suppressWhenFocused: boolean;
  sound: NotificationSoundPreset;
  soundVolume: number;
}

export interface AgentLaunchConfig {
  enabled: boolean;
  permissionOverride: AgentPermissionMode | 'inherit';
  extraArgs: string;
}

export type SourceControlAiAgent = 'auto' | 'codex' | 'antigravity';
export type SourceControlAiEffort = '' | 'low' | 'medium' | 'high';

export interface SourceControlAiSettings {
  enabled: boolean;
  agent: SourceControlAiAgent;
  model: string;
  effort: SourceControlAiEffort;
  customPrompt: string;
}

export interface TakoSettings {
  customAgents: CustomAgentConfig[];
  terminalLinkClickBehavior: 'actions' | 'open' | 'none';
  terminalUrlMiddleClickBehavior: 'actions' | 'open' | 'none';
  // General & Workspace
  language: UILanguage;
  checkForUpdates: boolean;
  defaultLaunchAgent: DefaultLaunchAgent;
  defaultShell: DefaultShellType;
  confirmOnCloseRunningTab: boolean;
  confirmClosePinnedTab: boolean;
  restoreRunningTerminalsOnLoad: boolean;
  closeWindowBehavior: CloseWindowBehavior;
  defaultLeftSidebarOpen: boolean;
  defaultRightSidebarOpen: boolean;

  // Agents & Permissions
  agentPermissionMode: AgentPermissionMode;
  defaultAgentId: AgentId;
  agentStatusHooksEnabled: boolean;
  allowLanAccess: boolean;
  mobileAutoRestoreFitMs: number | null;
  agentConfigs: Record<AgentId, AgentLaunchConfig>;
  sourceControlAi: SourceControlAiSettings;

  // Terminal Appearance & Behavior
  fontSize: number;
  fontSizeMobile: number;
  fontFamily: string;
  sharedTerminalZoom: number | null;
  sharedTerminalZoomMobile: number | null;
  syncTerminalZoomToGlobal: boolean;
  cursorStyle: CursorStyleType;
  cursorBlink: boolean;
  scrollbackDesktop: number;
  scrollbackMobile: number;

  // Notifications
  notifications: NotificationSettings;
}

const SETTINGS_STORAGE_KEY = 'tako_settings_v1';

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  agentTaskComplete: true,
  agentNeedsInput: true,
  agentFailed: true,
  desktopNotifications: true,
  suppressWhenFocused: true,
  sound: 'system',
  soundVolume: 75,
};

export const DEFAULT_AGENT_CONFIGS: Record<AgentId, AgentLaunchConfig> = {
  codex: { enabled: true, permissionOverride: 'inherit', extraArgs: '' },
  antigravity: { enabled: true, permissionOverride: 'inherit', extraArgs: '' },
};

export const DEFAULT_SOURCE_CONTROL_AI_SETTINGS: SourceControlAiSettings = {
  enabled: true,
  agent: 'auto',
  model: '',
  effort: 'low',
  customPrompt: '',
};

const LEGACY_DEFAULT_FONT_FAMILY = '"Cascadia Code", "JetBrains Mono", Consolas, monospace';

export const DEFAULT_SETTINGS: TakoSettings = {
  customAgents: [],
  terminalLinkClickBehavior: 'actions',
  terminalUrlMiddleClickBehavior: 'open',
  language: 'en',
  checkForUpdates: true,
  defaultLaunchAgent: 'codex',
  defaultShell: 'powershell',
  confirmOnCloseRunningTab: true,
  confirmClosePinnedTab: true,
  restoreRunningTerminalsOnLoad: true,
  closeWindowBehavior: 'tray',
  defaultLeftSidebarOpen: true,
  defaultRightSidebarOpen: true,
  agentPermissionMode: 'default',
  defaultAgentId: 'codex',
  agentStatusHooksEnabled: true,
  allowLanAccess: false,
  mobileAutoRestoreFitMs: null,
  agentConfigs: {
    codex: { ...DEFAULT_AGENT_CONFIGS.codex },
    antigravity: { ...DEFAULT_AGENT_CONFIGS.antigravity },
  },
  sourceControlAi: { ...DEFAULT_SOURCE_CONTROL_AI_SETTINGS },
  fontSize: 14,
  fontSizeMobile: 13,
  fontFamily:
    '"Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", "Tako Nerd Font Symbols", monospace',
  sharedTerminalZoom: null,
  sharedTerminalZoomMobile: null,
  syncTerminalZoomToGlobal: false,
  cursorStyle: 'block',
  cursorBlink: true,
  scrollbackDesktop: 5000,
  scrollbackMobile: 2500,
  notifications: { ...DEFAULT_NOTIFICATION_SETTINGS },
};

export function loadSettings(): TakoSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const legacyFont = Number(localStorage.getItem('tako_term_font_size'));
    const parsed = raw ? JSON.parse(raw) : {};
    const lang: UILanguage = parsed.language === 'vi' ? 'vi' : 'en';
    const permMode: AgentPermissionMode =
      parsed.agentPermissionMode === 'auto-edit' || parsed.agentPermissionMode === 'full-access'
        ? parsed.agentPermissionMode
        : 'default';
    const defAgent: AgentId = parsed.defaultAgentId === 'antigravity' ? 'antigravity' : 'codex';
    const parsedAgents = parsed.agentConfigs ?? {};
    const fontFamily =
      typeof parsed.fontFamily === 'string' &&
      parsed.fontFamily.trim() !== '' &&
      parsed.fontFamily !== LEGACY_DEFAULT_FONT_FAMILY
        ? parsed.fontFamily
        : DEFAULT_SETTINGS.fontFamily;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      customAgents: Array.isArray(parsed.customAgents) ? parsed.customAgents.filter((item: unknown): item is CustomAgentConfig => Boolean(item && typeof item === 'object' && typeof (item as CustomAgentConfig).id === 'string' && typeof (item as CustomAgentConfig).name === 'string' && typeof (item as CustomAgentConfig).command === 'string')).slice(0,50) : [],
      language: lang,
      terminalLinkClickBehavior: ['actions', 'open', 'none'].includes(parsed.terminalLinkClickBehavior) ? parsed.terminalLinkClickBehavior : DEFAULT_SETTINGS.terminalLinkClickBehavior,
      terminalUrlMiddleClickBehavior: ['actions', 'open', 'none'].includes(parsed.terminalUrlMiddleClickBehavior) ? parsed.terminalUrlMiddleClickBehavior : DEFAULT_SETTINGS.terminalUrlMiddleClickBehavior,
      agentPermissionMode: permMode,
      defaultAgentId: defAgent,
      mobileAutoRestoreFitMs:
        typeof parsed.mobileAutoRestoreFitMs === 'number' &&
        Number.isFinite(parsed.mobileAutoRestoreFitMs) &&
        parsed.mobileAutoRestoreFitMs >= 0
          ? parsed.mobileAutoRestoreFitMs
          : null,
      agentConfigs: {
        codex: { ...DEFAULT_AGENT_CONFIGS.codex, ...(parsedAgents.codex ?? {}) },
        antigravity: { ...DEFAULT_AGENT_CONFIGS.antigravity, ...(parsedAgents.antigravity ?? {}) },
      },
      sourceControlAi: {
        ...DEFAULT_SOURCE_CONTROL_AI_SETTINGS,
        ...(parsed.sourceControlAi && typeof parsed.sourceControlAi === 'object' ? parsed.sourceControlAi : {}),
        agent:
          parsed.sourceControlAi?.agent === 'codex' || parsed.sourceControlAi?.agent === 'antigravity'
            ? parsed.sourceControlAi.agent
            : 'auto',
        effort:
          parsed.sourceControlAi?.effort === '' ||
          parsed.sourceControlAi?.effort === 'low' ||
          parsed.sourceControlAi?.effort === 'medium' ||
          parsed.sourceControlAi?.effort === 'high'
            ? parsed.sourceControlAi.effort
            : DEFAULT_SOURCE_CONTROL_AI_SETTINGS.effort,
        model:
          typeof parsed.sourceControlAi?.model === 'string'
            ? parsed.sourceControlAi.model
            : DEFAULT_SOURCE_CONTROL_AI_SETTINGS.model,
        customPrompt:
          typeof parsed.sourceControlAi?.customPrompt === 'string'
            ? parsed.sourceControlAi.customPrompt
            : DEFAULT_SOURCE_CONTROL_AI_SETTINGS.customPrompt,
        enabled:
          typeof parsed.sourceControlAi?.enabled === 'boolean'
            ? parsed.sourceControlAi.enabled
            : DEFAULT_SOURCE_CONTROL_AI_SETTINGS.enabled,
      },
      fontFamily,
      fontSize:
        Number.isFinite(parsed.fontSize) && parsed.fontSize >= 8 && parsed.fontSize <= 32
          ? parsed.fontSize
          : Number.isFinite(legacyFont) && legacyFont >= 8 && legacyFont <= 32
            ? legacyFont
            : DEFAULT_SETTINGS.fontSize,
      fontSizeMobile:
        typeof parsed.fontSizeMobile === 'number' &&
        Number.isFinite(parsed.fontSizeMobile) &&
        parsed.fontSizeMobile >= 8 &&
        parsed.fontSizeMobile <= 32
          ? parsed.fontSizeMobile
          : DEFAULT_SETTINGS.fontSizeMobile,
      syncTerminalZoomToGlobal:
        typeof parsed.syncTerminalZoomToGlobal === 'boolean'
          ? parsed.syncTerminalZoomToGlobal
          : DEFAULT_SETTINGS.syncTerminalZoomToGlobal,
      notifications: {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        ...(parsed.notifications && typeof parsed.notifications === 'object' ? parsed.notifications : {}),
        sound: (() => {
          const raw = parsed.notifications?.sound as string | undefined;
          if (raw === 'chime') return 'two-tone';
          if (raw === 'ping') return 'ding';
          if (raw === 'subtle') return 'blip';
          const valid: NotificationSoundPreset[] = [
            'system',
            'two-tone',
            'bong',
            'thump',
            'blip',
            'sonar',
            'blop',
            'ding',
            'clack',
            'beep',
            'none',
          ];
          return raw && valid.includes(raw as NotificationSoundPreset)
            ? (raw as NotificationSoundPreset)
            : DEFAULT_NOTIFICATION_SETTINGS.sound;
        })(),
        soundVolume:
          typeof parsed.notifications?.soundVolume === 'number' &&
          Number.isFinite(parsed.notifications.soundVolume)
            ? Math.max(0, Math.min(100, Math.round(parsed.notifications.soundVolume)))
            : DEFAULT_NOTIFICATION_SETTINGS.soundVolume,
      },
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function resolveTerminalFontFamily(configuredFontFamily: string, isMobile: boolean): string {
  if (!isMobile || configuredFontFamily !== DEFAULT_SETTINGS.fontFamily) {
    return configuredFontFamily;
  }
  return `ui-monospace, "SF Mono", "Menlo", ${configuredFontFamily}`;
}

export function resolveEffectiveAgentPermission(
  agent: AgentId,
  settings: TakoSettings,
): AgentPermissionMode {
  const override = settings.agentConfigs?.[agent]?.permissionOverride;
  if (override && override !== 'inherit') return override;
  return settings.agentPermissionMode;
}

/**
 * Builds the launch intent command (model, effort, fastMode, prompt) WITHOUT permission flags or extraArgs.
 * The Go daemon authoritatively injects permission flags and extraArgs from SQLite app_settings.
 */
export function buildAgentLaunchCommand(
  agent: AgentId,
  opts?: { model?: string; effort?: string; fastMode?: boolean; prompt?: string; platform?: string },
): string {
  const quoteArg = (arg: string) => {
    const clean = arg.replace(/\r?\n/g, ' ').trim();
    if (opts?.platform && opts.platform !== 'windows') return `'${clean.replace(/'/g, "'\\''")}'`;
    return `"${clean.replace(/"/g, '\\"')}"`;
  };
  if (agent === 'codex') {
    const parts = ['codex'];
    if (opts?.model) {
      parts.push('-m', opts.model);
    }
    if (opts?.effort && opts.effort !== 'default') {
      parts.push('-c', `model_reasoning_effort="${opts.effort}"`);
    }
    if (opts?.fastMode) {
      parts.push('-c', 'service_tier="fast"');
    }
    if (opts?.prompt?.trim()) {
      parts.push(quoteArg(opts.prompt));
    }
    return parts.join(' ');
  }
  const parts = ['agy'];
  if (opts?.model) {
    parts.push('--model', opts.model);
  }
  if (opts?.effort && opts.effort !== 'default') {
    parts.push('--effort', opts.effort);
  }
  if (opts?.prompt?.trim()) {
    parts.push(quoteArg(opts.prompt));
  }
  return parts.join(' ');
}

export function buildEffectiveAgentCommand(
  agent: AgentId,
  settings: TakoSettings,
  opts?: { model?: string; effort?: string; fastMode?: boolean; prompt?: string },
): string {
  const perm = resolveEffectiveAgentPermission(agent, settings);
  const extra = (settings.agentConfigs?.[agent]?.extraArgs ?? '').trim();
  const quoteArg = (arg: string) => {
    const clean = arg.replace(/\r?\n/g, ' ').trim().replace(/"/g, '\\"');
    return `"${clean}"`;
  };

  if (agent === 'codex') {
    const parts = ['codex'];
    if (perm === 'full-access') {
      parts.push('--dangerously-bypass-approvals-and-sandbox');
    } else if (perm === 'auto-edit') {
      parts.push('--sandbox', 'workspace-write', '--ask-for-approval', 'on-request');
    }
    if (opts?.model) {
      parts.push('-m', opts.model);
    }
    if (opts?.effort && opts.effort !== 'default') {
      parts.push('-c', `model_reasoning_effort="${opts.effort}"`);
    }
    if (opts?.fastMode) {
      parts.push('-c', 'service_tier="fast"');
    }
    if (extra) {
      parts.push(extra);
    }
    if (opts?.prompt?.trim()) {
      parts.push(quoteArg(opts.prompt));
    }
    return parts.join(' ');
  }

  const parts = ['agy'];
  if (perm === 'full-access') {
    parts.push('--dangerously-skip-permissions');
  } else if (perm === 'auto-edit') {
    parts.push('--mode', 'accept-edits');
  }
  if (opts?.model) {
    parts.push('--model', opts.model);
  }
  if (opts?.effort && opts.effort !== 'default') {
    parts.push('--effort', opts.effort);
  }
  if (extra) {
    parts.push(extra);
  }
  if (opts?.prompt?.trim()) {
    parts.push(quoteArg(opts.prompt));
  }
  return parts.join(' ');
}

export function usesMobileTerminalFont(): boolean {
  return window.innerWidth < 768 || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export function saveSettings(next: Partial<TakoSettings>): TakoSettings {
  if (next.fontSize !== undefined) next = { ...next, sharedTerminalZoom: null };
  if (next.fontSizeMobile !== undefined) next = { ...next, sharedTerminalZoomMobile: null };
  const merged: TakoSettings = {
    ...loadSettings(),
    ...next,
  };
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged));
  if (typeof next.fontSize === 'number') {
    localStorage.setItem('tako_term_font_size', String(next.fontSize));
  }
  patchSyncedPref(
    'app_settings',
    next as Record<string, unknown>,
    merged as unknown as Record<string, unknown>,
  );
  window.dispatchEvent(new CustomEvent<TakoSettings>('tako:settings-updated', { detail: merged }));
  return merged;
}
