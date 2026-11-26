export type UILanguage = 'en' | 'vi';
export type DefaultLaunchAgent = 'codex' | 'shell' | 'none';
export type DefaultShellType = 'powershell' | 'pwsh' | 'cmd';
export type CursorStyleType = 'block' | 'bar' | 'underline';

export interface TakoSettings {
  // General & Workspace
  language: UILanguage;
  defaultLaunchAgent: DefaultLaunchAgent;
  defaultShell: DefaultShellType;
  confirmOnCloseRunningTab: boolean;
  restoreRunningTerminalsOnLoad: boolean;
  defaultLeftSidebarOpen: boolean;
  defaultRightSidebarOpen: boolean;

  // Terminal Appearance & Behavior
  fontSize: number;
  fontFamily: string;
  cursorStyle: CursorStyleType;
  cursorBlink: boolean;
  scrollbackDesktop: number;
  scrollbackMobile: number;
}

const SETTINGS_STORAGE_KEY = 'tako_settings_v1';

export const DEFAULT_SETTINGS: TakoSettings = {
  language: 'en',
  defaultLaunchAgent: 'codex',
  defaultShell: 'powershell',
  confirmOnCloseRunningTab: true,
  restoreRunningTerminalsOnLoad: true,
  defaultLeftSidebarOpen: true,
  defaultRightSidebarOpen: true,
  fontSize: 13.5,
  fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
  cursorStyle: 'block',
  cursorBlink: true,
  scrollbackDesktop: 5000,
  scrollbackMobile: 2500,
};

export function loadSettings(): TakoSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const legacyFont = Number(localStorage.getItem('tako_term_font_size'));
    const parsed = raw ? JSON.parse(raw) : {};
    const lang: UILanguage = parsed.language === 'vi' ? 'vi' : 'en';
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      language: lang,
      fontSize:
        typeof parsed.fontSize === 'number'
          ? parsed.fontSize
          : Number.isFinite(legacyFont) && legacyFont >= 8 && legacyFont <= 28
            ? legacyFont
            : DEFAULT_SETTINGS.fontSize,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(next: Partial<TakoSettings>): TakoSettings {
  const merged: TakoSettings = {
    ...loadSettings(),
    ...next,
  };
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged));
  if (typeof next.fontSize === 'number') {
    localStorage.setItem('tako_term_font_size', String(next.fontSize));
  }
  window.dispatchEvent(new CustomEvent<TakoSettings>('tako:settings-updated', { detail: merged }));
  return merged;
}
