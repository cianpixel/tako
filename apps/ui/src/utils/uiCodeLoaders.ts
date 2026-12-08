import { cachedModule } from './idlePrewarm';
export const loadSettingsModal = cachedModule(() =>
  import('../components/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
export const loadCommandPalette = cachedModule(() =>
  import('../components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
export const loadCreateWorktreeModal = cachedModule(() =>
  import('../components/CreateWorktreeModal').then((m) => ({ default: m.CreateWorktreeModal })),
);
export const loadFolderPickerModal = cachedModule(() =>
  import('../components/FolderPickerModal').then((m) => ({ default: m.FolderPickerModal })),
);
export const loadAddProjectModal = cachedModule(() =>
  import('../components/AddProjectModal').then((m) => ({ default: m.AddProjectModal })),
);
export const loadDeleteWorktreeDialog = cachedModule(() =>
  import('../components/DeleteWorktreeDialog').then((m) => ({ default: m.DeleteWorktreeDialog })),
);
export const loadTabLauncherMenu = cachedModule(() =>
  import('../components/TabLauncherMenu').then((m) => ({ default: m.TabLauncherMenu })),
);
export const loadResumeAccountModal = cachedModule(() =>
  import('../components/ResumeAccountModal').then((m) => ({ default: m.ResumeAccountModal })),
);
export const appModalWarmers = [
  loadSettingsModal,
  loadCommandPalette,
  loadCreateWorktreeModal,
  loadTabLauncherMenu,
  loadResumeAccountModal,
];
export const sidebarModalWarmers = [
  loadAddProjectModal,
  loadFolderPickerModal,
  loadDeleteWorktreeDialog,
];
export function onCodeIntent(load: () => Promise<unknown>) {
  const warm = () => {
    void load().catch(() => {});
  };
  return { onPointerEnter: warm, onFocus: warm };
}
